export type Crop = { x:number; y:number; w:number; h:number };
export type Upload = { id: string; name: string; mime: string; sourceImageId?:string; crop?:Crop };
export type Model = { model: string; displayName: string; defaultReasoningEffort: string; supportedReasoningEfforts: { reasoningEffort: string; description: string }[]; isDefault?: boolean };
export type Analysis = {
  title: string; recognizedQuestion: string; knowledgeCategory?: string; relatedKnowledgeCategories?: string[]; knowledgePoints: string[];
  originalWorkSummary: string; correctionSummary: string;
  errors: { label: string; location: string; evidence: string; explanation: string; advice: string; certainty: 'observed' | 'needs_confirmation' }[];
  correctApproach: string; commonMistakeWarning?: string; uncertainReadings: string[];
  newLabelSuggestions: { name: string; definition: string; evidence: string }[];
};
export type AnalysisResult = { provider?:'codex'|'qwen'; model: string; requestedModel: string; effort: string; analyzedAt: string; analysis: Analysis };
export type Job = { id: string; provider?:'codex'|'qwen'; imageIds: string[]; model: string; effort: string; note: string; createdAt: string; status: string; message: string; result: AnalysisResult | null };
export type KnowledgeCategory = { id: string; name: string };
export type ErrorLabel = { id: string; name: string; definition: string; enabled: boolean; builtIn: boolean };
export type NotebookRecord = { jobId: string; primaryCategory: string; relatedCategories: string[]; labels: Pick<ErrorLabel,'id'|'name'>[]; confirmedAt: string; updatedAt: string };
export type Statistics = { total: number; knowledge: { id: string; name: string; count: number }[]; errors: { id: string; name: string; count: number }[] };
export type BatchPart = Crop & { imageId:string };
export type BatchCandidate = { id:string; title:string; parts:BatchPart[]; confidence:'high'|'medium'|'low'; note:string };
export type ImportBatch = { id:string; sourceImageIds:string[]; candidates:BatchCandidate[]; provider:'codex'|'qwen'; model:string; effort:string; note:string; status:'queued'|'running'|'review'|'failed'|'confirmed'; message:string; createdAt:string; updatedAt:string; version:number; jobIds:string[] };
