import { Studio } from "@/components/studio/Studio";

export default async function MonitorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Studio id={id} initialMonitor />;
}
