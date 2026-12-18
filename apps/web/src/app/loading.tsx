import { OrbitLoader } from "@/components/OrbitLoader";

/** Carregamento global: lua âmbar orbitando o símbolo Órbita. */
export default function Loading() {
  return (
    <main className="flex min-h-[60dvh] items-center justify-center px-6">
      <OrbitLoader />
    </main>
  );
}
