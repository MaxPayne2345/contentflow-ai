import { MaterialDetailPage } from "@/components/material-detail-page";

export default async function MaterialPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MaterialDetailPage materialId={id} />;
}
