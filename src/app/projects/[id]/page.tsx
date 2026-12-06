import { Studio } from "@/components/studio/Studio";

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ monitor?: string }> }) {
  const { id } = await params;
  const { monitor } = await searchParams;
  return <Studio id={id} initialMonitor={monitor === "1"} />;
}
