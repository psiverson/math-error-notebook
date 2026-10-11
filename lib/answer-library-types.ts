export type AnswerRegion = { id:string; pageId:string; kind:'stem'|'diagram'|'solution'; subquestionId:string; x:number; y:number; w:number; h:number };
export type AnswerSubquestion = { id:string; label:string; prompt:string; answer:string; solution:string };
export type AnswerContent = {
  title:string; source:string; questionNumber:string; grade:string;
  commonStem:string; sharedSolution:string; diagramNotes:string;
  subquestions:AnswerSubquestion[]; expectedSubquestionLabels:string[];
  knowledgePoints:string[]; warnings:string[]; regions:AnswerRegion[];
};
export type AnswerProblem = AnswerContent & {
  id:string; documentId:string; version:number; reviewStatus:'draft'|'verified';
  createdAt:string; updatedAt:string; duplicateIds:string[];
};
export type AnswerPage = { id:string; documentId:string; pageNumber:number; width:number; height:number; mime:string };
export type AnswerOriginal = { id:string; name:string; mime:string };
export type AnswerDocument = {
  id:string; name:string; digest:string; createdAt:string; updatedAt:string;
  status:'ready'|'queued'|'running'|'review'|'failed'|'cancelled';
  message:string; provider:string; model:string; effort:string; note:string;
  attempt:number; recognitionMode?:'initial'|'append'; executionMode?:'batch'|'single'; pages:AnswerPage[]; originals:AnswerOriginal[]; problemCount:number;
};
export type AnswerVersion = { problemId:string; version:number; reviewStatus:'draft'|'verified'; content:AnswerContent; createdAt:string };
export type AnswerOverview = { documents:AnswerDocument[]; problems:AnswerProblem[]; queue:{running:number; queued:number; paused:boolean; batchRunning?:number; batchQueued?:number; singleRunning?:number; singleQueued?:number}; };
