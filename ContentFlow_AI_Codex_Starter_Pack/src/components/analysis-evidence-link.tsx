import Link from "next/link";
import { analysisEvidenceHref } from "@/lib/analysis-evidence";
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
      href={analysisEvidenceHref(materialId, evidence)}
    >
      Источник: «{evidence.quote}»
    </Link>
  );
}
