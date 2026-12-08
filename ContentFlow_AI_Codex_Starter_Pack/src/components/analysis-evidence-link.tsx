import Link from "next/link";
import type { AnalysisEvidence } from "@/lib/analysis-schema";

export function AnalysisEvidenceLink({
  materialId,
  evidence,
}: {
  materialId: string;
  evidence: AnalysisEvidence;
}) {
  return (
    <Link
      className="analysis-evidence-link"
      href={`/materials/${encodeURIComponent(materialId)}#evidence-${evidence.chunkIndex}-${evidence.start}-${evidence.end}`}
    >
      Источник: «{evidence.quote}»
    </Link>
  );
}
