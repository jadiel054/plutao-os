#!/usr/bin/env python3
"""Bot Loja — render de vídeo da fila de execução (F3 do executor).

Motor entregue: template ffmpeg + Pillow + TTS offline Kokoro, no
formato visual "provador" (abertura de encomenda → produto em destaque
→ demonstração com foto e legendas → preço/CTA). Modelo gerada animada
é encaixe futuro atrás desta mesma interface: hoje não há API
generativa gratuita contínua viável (tiers free são trial/marca
d'água/sem uso comercial/manual; modelos open exigem GPU de 16–24 GB,
que o runner não tem). O registro do vídeo guarda `engine`/`voice`
para o painel nomear o motor com honestidade.

Fluxo no runner (browser-worker, após a rodada):
  1. GET  {api}/api/bots/store/videos/worker   (Bearer CRON_SECRET)
     → vídeos pendentes já marcados `rendering` (claim).
  2. Para cada vídeo: baixa a foto do produto, sintetiza a narração
     (Kokoro pt-BR se o modelo estiver presente; senão trilha silenciosa
     registrada como voice="none"), renderiza MP4 1080x1920, sobe para
     GitHub Releases (tag `store-videos`) e registra o resultado.
  3. POST {api}/api/bots/store/videos/worker   (resultado por vídeo)
  Falha de um vídeo não derruba os outros (padrão scriptFailures).

Modo prova local (sem API/upload):
  render_store_videos.py --local-job job.json --out-dir ./out
  job.json: um objeto no formato do vídeo (productTitle, imageUrl,
  priceCents, narrationLines, ...). Gera o MP4 e imprime o resumo JSON.

Requisitos firmes do formato: matéria-prima da F1 (foto/vendedor/
desconto/parcelas), aviso de publicidade (#publi) e de conteúdo
gerado com ajuda de IA na tela, preço datado, sem depoimento falso —
demonstração, benefícios só os do anúncio (o roteiro já impõe isso).
Sem música nesta fatia (pool licenciado é decisão posterior).
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import textwrap
import time
import urllib.request
import wave
from datetime import date
from pathlib import Path

W, H = 1080, 1920
FPS = 30
ENGINE = "template-ffmpeg"
RELEASE_TAG = "store-videos"

BG_TOP = (10, 26, 20)
BG_BOTTOM = (4, 12, 9)
ACCENT = (52, 211, 153)
TEXT = (240, 253, 244)
MUTED = (167, 199, 183)
CARD = (16, 42, 32)

FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]
FONT_REGULAR_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
]


def find_font(candidates: list[str]) -> str:
    for candidate in candidates:
        if Path(candidate).exists():
            return candidate
    raise RuntimeError("Fonte TTF não encontrada (instale fonts-dejavu-core)")


def format_price(cents: int) -> str:
    reais, rest = divmod(abs(cents), 100)
    grouped = f"{reais:,}".replace(",", ".")
    return f"R$ {grouped},{rest:02d}"


def http_json(url: str, *, method: str = "GET", body: dict | None = None,
              headers: dict | None = None, timeout: int = 60) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    for key, value in (headers or {}).items():
        req.add_header(key, value)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode()
        return json.loads(raw) if raw else {}


def download(url: str, dest: Path, timeout: int = 60) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "plutao-store-video/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp, open(dest, "wb") as out:
        out.write(resp.read())


# ---------------------------------------------------------------------------
# TTS (Kokoro offline; ausência degrada para trilha silenciosa honesta)
# ---------------------------------------------------------------------------

class Narrator:
    def __init__(self) -> None:
        self.voice_label = "none"
        self._kokoro = None
        model = os.environ.get("KOKORO_MODEL", "")
        voices = os.environ.get("KOKORO_VOICES", "")
        if model and voices and Path(model).exists() and Path(voices).exists():
            try:
                from kokoro_onnx import Kokoro

                self._kokoro = Kokoro(model, voices)
                self.voice_label = "kokoro:pf_dora"
            except Exception as error:  # noqa: BLE001 - degrada com honestidade
                print(f"[tts] Kokoro indisponível ({error}); trilha silenciosa", flush=True)

    def synth(self, text: str, dest: Path) -> float:
        """Sintetiza uma linha; devolve a duração em segundos."""
        if self._kokoro is not None:
            import soundfile as sf

            samples, sample_rate = self._kokoro.create(
                text, voice="pf_dora", speed=1.05, lang="pt-br"
            )
            sf.write(str(dest), samples, sample_rate)
            return len(samples) / sample_rate
        duration = max(1.6, min(6.0, len(text) / 14.0))
        sample_rate = 24000
        with wave.open(str(dest), "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(sample_rate)
            wav.writeframes(b"\x00\x00" * int(duration * sample_rate))
        return duration


# ---------------------------------------------------------------------------
# Composição das cenas (Pillow)
# ---------------------------------------------------------------------------

def gradient_bg():
    from PIL import Image

    img = Image.new("RGB", (W, H), BG_TOP)
    px = img.load()
    for y in range(H):
        t = y / H
        color = tuple(int(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * t) for i in range(3))
        for x in range(0, W, 4):
            for dx in range(4):
                if x + dx < W:
                    px[x + dx, y] = color
    return img


def draw_centered(draw, text: str, y: int, font, fill=TEXT, width_chars: int = 26,
                  line_spacing: int = 12) -> int:
    # Quebra por largura real em pixels (margem segura p/ o zoom suave).
    max_width = W - 140
    lines: list[str] = []
    for paragraph in text.split("\n"):
        current = ""
        for word in paragraph.split():
            trial = f"{current} {word}".strip()
            bbox = draw.textbbox((0, 0), trial, font=font)
            if bbox[2] - bbox[0] > max_width and current:
                lines.append(current)
                current = word
            else:
                current = trial
        if current:
            lines.append(current)
    for line in lines:
        bbox = draw.textbbox((0, 0), line, font=font)
        draw.text(((W - (bbox[2] - bbox[0])) / 2, y), line, font=font, fill=fill)
        y += (bbox[3] - bbox[1]) + line_spacing
    return y


def paste_product(img, photo_path: Path, box: tuple[int, int, int, int]) -> None:
    from PIL import Image, ImageDraw

    x0, y0, x1, y1 = box
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle(box, radius=36, fill=(255, 255, 255))
    photo = Image.open(photo_path).convert("RGB")
    photo.thumbnail((x1 - x0 - 48, y1 - y0 - 48), Image.LANCZOS)
    img.paste(photo, (x0 + (x1 - x0 - photo.width) // 2, y0 + (y1 - y0 - photo.height) // 2))


def footer(draw, font_small) -> None:
    draw_centered(
        draw,
        "#publi · Conteúdo gerado com ajuda de IA",
        H - 120,
        font_small,
        fill=MUTED,
        width_chars=44,
    )


def scene_unboxing(photo_path: Path, job: dict, fonts) -> "object":
    from PIL import ImageDraw

    img = gradient_bg()
    draw = ImageDraw.Draw(img)
    draw_centered(draw, "Chegou a encomenda!", 150, fonts["title"], fill=ACCENT)
    paste_product(img, photo_path, (90, 360, W - 90, 1240))
    draw_centered(draw, job["productTitle"], 1300, fonts["body"], width_chars=30)
    if job.get("sellerName"):
        draw_centered(draw, f"Vendido por {job['sellerName']}", 1560, fonts["small"], fill=MUTED)
    footer(draw, fonts["small"])
    return img


def scene_demo(photo_path: Path, job: dict, fonts, subtitle: str) -> "object":
    from PIL import ImageDraw

    img = gradient_bg()
    draw = ImageDraw.Draw(img)
    paste_product(img, photo_path, (70, 140, W - 70, 1180))
    # Legenda queimada em caixa, legível no celular.
    draw.rounded_rectangle((60, 1260, W - 60, 1620), radius=28, fill=CARD)
    draw_centered(draw, subtitle, 1300, fonts["subtitle"], width_chars=30)
    footer(draw, fonts["small"])
    return img


def scene_offer(photo_path: Path, job: dict, fonts, today: str) -> "object":
    from PIL import ImageDraw

    img = gradient_bg()
    draw = ImageDraw.Draw(img)
    paste_product(img, photo_path, (150, 120, W - 150, 820))
    y = 880
    if job.get("previousPriceCents"):
        y = draw_centered(
            draw, f"De {format_price(job['previousPriceCents'])}", y, fonts["body"], fill=MUTED
        )
    y = draw_centered(draw, format_price(job["priceCents"]), y + 10, fonts["price"], fill=ACCENT)
    if job.get("discountPercent"):
        y = draw_centered(draw, f"-{job['discountPercent']}% hoje", y + 6, fonts["body"])
    installments = job.get("installments")
    if installments:
        sem_juros = " sem juros" if installments.get("interestFree") else ""
        y = draw_centered(
            draw,
            f"{installments['count']}x de {format_price(round(installments['amount'] * 100))}{sem_juros}",
            y + 6,
            fonts["body"],
            fill=MUTED,
        )
    y = draw_centered(draw, "Link na bio e nos comentários", y + 50, fonts["body"])
    draw_centered(draw, f"Preço de {today} · pode mudar", y + 24, fonts["small"], fill=MUTED)
    footer(draw, fonts["small"])
    return img


# ---------------------------------------------------------------------------
# Render (ffmpeg: segmentos com zoom suave + concat + narração)
# ---------------------------------------------------------------------------

def run_ffmpeg(args: list[str]) -> None:
    proc = subprocess.run(
        ["ffmpeg", "-y", "-v", "error", *args],
        capture_output=True,
        text=True,
        timeout=600,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg falhou: {proc.stderr[-800:]}")


def render_video(job: dict, workdir: Path, narrator: Narrator) -> dict:
    from PIL import ImageFont

    started = time.time()
    fonts = {
        "title": ImageFont.truetype(find_font(FONT_CANDIDATES), 84),
        "price": ImageFont.truetype(find_font(FONT_CANDIDATES), 120),
        "body": ImageFont.truetype(find_font(FONT_CANDIDATES), 54),
        "subtitle": ImageFont.truetype(find_font(FONT_CANDIDATES), 56),
        "small": ImageFont.truetype(find_font(FONT_REGULAR_CANDIDATES), 38),
    }
    photo_path = workdir / "product.jpg"
    if job.get("imagePath"):
        photo_path = Path(job["imagePath"])
    else:
        download(job["imageUrl"], photo_path)

    lines = [line for line in job.get("narrationLines", []) if line.strip()]
    if not lines:
        lines = [job["productTitle"]]
    today = date.today().strftime("%d/%m/%Y")

    # Segmentos: (imagem, duração, wav|None)
    segments: list[tuple[Path, float, Path | None]] = []
    intro_img = workdir / "scene-intro.png"
    scene_unboxing(photo_path, job, fonts).save(intro_img)
    segments.append((intro_img, 2.4, None))

    for index, line in enumerate(lines):
        wav = workdir / f"line-{index}.wav"
        duration = narrator.synth(line, wav) + 0.25
        img_path = workdir / f"scene-demo-{index}.png"
        scene_demo(photo_path, job, fonts, line).save(img_path)
        segments.append((img_path, duration, wav))

    offer_img = workdir / "scene-offer.png"
    scene_offer(photo_path, job, fonts, today).save(offer_img)
    segments.append((offer_img, 3.2, None))

    clips: list[Path] = []
    for index, (img_path, duration, wav) in enumerate(segments):
        clip = workdir / f"clip-{index}.mp4"
        frames = max(1, int(duration * FPS))
        zoom = (
            f"scale={W * 2}:{H * 2},"
            f"zoompan=z='min(zoom+0.0005,1.05)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'"
            f":d={frames}:s={W}x{H}:fps={FPS}"
        )
        args = ["-loop", "1", "-i", str(img_path)]
        if wav is not None:
            args += ["-i", str(wav)]
        else:
            args += ["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono"]
        args += [
            "-vf", zoom,
            "-t", f"{duration:.2f}",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", str(FPS),
            "-c:a", "aac", "-ar", "24000", "-ac", "1",
            "-shortest", str(clip),
        ]
        run_ffmpeg(args)
        clips.append(clip)

    concat_list = workdir / "concat.txt"
    concat_list.write_text("".join(f"file '{clip}'\n" for clip in clips))
    out = workdir / "video.mp4"
    run_ffmpeg([
        "-f", "concat", "-safe", "0", "-i", str(concat_list),
        "-c", "copy", "-movflags", "+faststart", str(out),
    ])

    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration,size",
         "-of", "json", str(out)],
        capture_output=True, text=True, timeout=60,
    )
    info = json.loads(probe.stdout or "{}").get("format", {})
    return {
        "path": str(out),
        "engine": ENGINE,
        "voice": narrator.voice_label,
        "renderMs": int((time.time() - started) * 1000),
        "durationSec": round(float(info.get("duration", 0))),
        "sizeBytes": int(info.get("size", out.stat().st_size)),
    }


# ---------------------------------------------------------------------------
# Upload GitHub Releases (URL pública gratuita; repo público)
# ---------------------------------------------------------------------------

def upload_to_release(video_path: Path, asset_name: str) -> str:
    token = os.environ.get("GITHUB_TOKEN", "")
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    if not token or not repo:
        raise RuntimeError("GITHUB_TOKEN/GITHUB_REPOSITORY ausentes para subir o MP4")
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    api = f"https://api.github.com/repos/{repo}"
    try:
        release = http_json(f"{api}/releases/tags/{RELEASE_TAG}", headers=headers)
    except Exception:
        release = http_json(
            f"{api}/releases",
            method="POST",
            headers=headers,
            body={
                "tag_name": RELEASE_TAG,
                "name": "Bot Loja — vídeos gerados",
                "body": "MP4s gerados pelo Bot Loja (F3). Conteúdo publicitário gerado com ajuda de IA.",
            },
        )
    for asset in release.get("assets", []):
        if asset.get("name") == asset_name:
            req = urllib.request.Request(
                f"{api}/releases/assets/{asset['id']}", method="DELETE"
            )
            for key, value in headers.items():
                req.add_header(key, value)
            urllib.request.urlopen(req, timeout=60).read()
    upload_url = release["upload_url"].split("{")[0]
    req = urllib.request.Request(
        f"{upload_url}?name={asset_name}",
        data=video_path.read_bytes(),
        method="POST",
    )
    for key, value in headers.items():
        req.add_header(key, value)
    req.add_header("Content-Type", "video/mp4")
    with urllib.request.urlopen(req, timeout=300) as resp:
        uploaded = json.loads(resp.read().decode())
    return uploaded["browser_download_url"]


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def process_job(job: dict, narrator: Narrator, *, upload: bool) -> dict:
    with tempfile.TemporaryDirectory(prefix="store-video-") as tmp:
        rendered = render_video(job, Path(tmp), narrator)
        video_url = None
        if upload:
            video_url = upload_to_release(
                Path(rendered["path"]), f"video-{job['id']}.mp4"
            )
        return {**rendered, "videoUrl": video_url}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api-base", default=os.environ.get("STORE_VIDEO_API_BASE", "http://127.0.0.1:3000"))
    parser.add_argument("--local-job", help="JSON de um job para prova local (sem API/upload)")
    parser.add_argument("--out-dir", default=".", help="pasta do MP4 no modo local")
    args = parser.parse_args()

    narrator = Narrator()

    if args.local_job:
        job = json.loads(Path(args.local_job).read_text())
        job.setdefault("id", "local")
        with tempfile.TemporaryDirectory(prefix="store-video-") as tmp:
            rendered = render_video(job, Path(tmp), narrator)
            out_dir = Path(args.out_dir)
            out_dir.mkdir(parents=True, exist_ok=True)
            dest = out_dir / f"video-{job['id']}.mp4"
            dest.write_bytes(Path(rendered["path"]).read_bytes())
            print(json.dumps({**rendered, "path": str(dest)}, ensure_ascii=False))
        return 0

    secret = os.environ.get("CRON_SECRET", "")
    if not secret:
        print("[store-video] CRON_SECRET ausente; nada a fazer", flush=True)
        return 0
    headers = {"Authorization": f"Bearer {secret}"}
    worker_url = f"{args.api_base}/api/bots/store/videos/worker"
    payload = http_json(worker_url, headers=headers)
    videos = payload.get("videos", [])
    print(f"[store-video] {len(videos)} vídeo(s) pendente(s)", flush=True)
    failures = 0
    for job in videos:
        try:
            result = process_job(job, narrator, upload=True)
            body = {"videoId": job["id"], "ok": True, **result}
            body.pop("path", None)
        except Exception as error:  # noqa: BLE001 - um vídeo não derruba os outros
            failures += 1
            body = {"videoId": job["id"], "ok": False, "error": str(error)[:500]}
            print(f"[store-video] falha em {job['id']}: {error}", flush=True)
        try:
            http_json(worker_url, method="POST", body=body, headers=headers)
        except Exception as error:  # noqa: BLE001
            failures += 1
            print(f"[store-video] registrar resultado falhou: {error}", flush=True)
    print(f"[store-video] fim: {len(videos) - failures} ok, {failures} falha(s)", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
