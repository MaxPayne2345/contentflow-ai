import { MaterialAnalysisPage } from "@/components/material-analysis-page";

export default async function MaterialAnalysisRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <MaterialAnalysisPage materialId={id} />;
}
