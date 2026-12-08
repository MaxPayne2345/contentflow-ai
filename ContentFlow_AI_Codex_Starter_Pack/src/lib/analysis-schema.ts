import { z } from "zod";

export const ANALYSIS_SCHEMA_VERSION = "1.0";
export const MAX_ANALYSIS_TEXT_OFFSET = 2 * 1024 * 1024;

const boundedText = (maxLength: number) =>
  z.string().min(1).max(maxLength).refine((value) => value.trim().length > 0);

const nullableText = (maxLength: number) =>
  z.string().max(maxLength).nullable();

export const analysisEvidenceSchema = z.object({
  chunkIndex: z.number().int().min(0).max(512),
  quote: boundedText(1_000),
  start: z.number().int().min(0).max(MAX_ANALYSIS_TEXT_OFFSET),
  end: z.number().int().min(1).max(MAX_ANALYSIS_TEXT_OFFSET),
}).strict().refine((evidence) => evidence.end > evidence.start, {
  message: "Evidence end must be greater than start.",
  path: ["end"],
});

const evidenceList = z.array(analysisEvidenceSchema).max(10);

export const analysisResultSchema = z.object({
  schemaVersion: z.literal(ANALYSIS_SCHEMA_VERSION),
  pipelineVersion: z.string().min(1).max(32).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
  provider: z.object({
    key: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/),
    model: nullableText(128),
  }).strict(),
  language: z.object({
    code: z.string().max(35).regex(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/).nullable(),
    confidence: z.number().min(0).max(1).nullable(),
  }).strict(),
  topic: z.object({
    text: boundedText(500),
    evidence: evidenceList,
  }).strict(),
  summary: boundedText(4_000),
  keyPoints: z.array(z.object({
    text: boundedText(1_200),
    evidence: evidenceList,
  }).strict()).max(50),
  facts: z.array(z.object({
    claim: boundedText(1_200),
    evidence: evidenceList,
    verification: z.literal("not_independently_verified"),
  }).strict()).max(50),
  arguments: z.array(z.object({
    claim: boundedText(1_200),
    premises: z.array(boundedText(500)).max(10),
    evidence: evidenceList,
  }).strict()).max(50),
  conclusions: z.array(z.object({
    text: boundedText(1_200),
    evidence: evidenceList,
  }).strict()).max(30),
  quotes: z.array(z.object({
    text: boundedText(1_000),
    evidence: analysisEvidenceSchema,
  }).strict()).max(30),
  terms: z.array(z.object({
    term: boundedText(200),
    definition: nullableText(800),
    evidence: evidenceList,
  }).strict()).max(100),
  audience: z.object({
    description: nullableText(1_000),
    basis: z.enum(["explicit", "inferred", "unknown"]),
    evidence: evidenceList,
  }).strict().superRefine((audience, context) => {
    if (audience.basis === "unknown" && (audience.description !== null || audience.evidence.length > 0)) {
      context.addIssue({
        code: "custom",
        message: "Unknown audience must not contain a description or evidence.",
      });
    }
  }),
  warnings: z.array(z.object({
    code: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/),
    message: boundedText(500),
    evidence: evidenceList,
  }).strict()).max(50),
}).strict();

export type AnalysisEvidence = z.infer<typeof analysisEvidenceSchema>;
export type AnalysisResult = z.infer<typeof analysisResultSchema>;
