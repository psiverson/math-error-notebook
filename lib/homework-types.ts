import type { AnswerProblem } from './answer-library-types';

export type HomeworkImage = { id: string; role: 'student' | 'teacher' | 'paper'; name: string; mime: string };
export type HomeworkReferenceResolution = {
  mode: 'library' | 'model' | 'mixed'; message: string;
  matches: { problemId: string; version: number; evidence: string }[];
  queries?: string[]; unmatched?: string[];
};
export type HomeworkLibraryDiagram = { id: string; jobId: string; index: number; name: string; problemId: string; pageNumber: number };
export type GradingQuestion = {
  questionNumber?: number; questionType?: 'choice' | 'fill' | 'written'; studentPageIndex?: number;
  referenceProblemId?: string; referenceSource?: 'library' | 'model' | 'not_compared';
  submissionStatus?: 'answered' | 'unanswered' | 'uncertain';
  questionLabel: string; questionStem?: string; studentAnswer: string; teacherAnswer: string; studentMethod: string; teacherMethod: string;
  answerComparison: 'correct' | 'incorrect' | 'uncertain' | 'not_compared'; methodComparison: 'same' | 'different' | 'uncertain' | 'not_compared'; methodValidity: 'valid' | 'invalid' | 'uncertain' | 'not_compared';
  answerReason: string; methodReason: string; correction: string; uncertainReadings: string[];
  studentRegions: { x: number; y: number; w: number; h: number; pageIndex?: number }[];
  status: string; statusLabel: string; processWarning: boolean;
};
export type HomeworkResult = { provider: string; model: string; effort: string; analyzedAt: string; referenceResolution?: HomeworkReferenceResolution; grading: {
  title: string; pairMatches: boolean; pairNote: string; uncertainReadings: string[]; questions: GradingQuestion[];
  summary: { total: number; correct: number; incorrect: number; differentMethod: number; needsReview: number; unanswered?: number; notRequired?: number; compared?: number };
} };
export type HomeworkJob = { id: string; studentImageId: string; studentImageIds: string[]; teacherImageIds: string[]; provider: string; model: string; effort: string; note: string; status: string; message: string; createdAt: string; result: HomeworkResult | null;
  checkin?: { date: string; durationMinutes: number; source: string } | null;
  exam?: { studentImageIds: string[]; paperImageIds: string[]; choiceMinutes: number | null; writtenMinutes: number | null; template?: 'shanghai_math' | 'general'; questionMinutes?: Record<string, number> } | null;
  answerSource?: 'images' | 'model' | 'auto' | 'library'; teacherAnswers?: (AnswerProblem & { problemId?: string })[];
  referenceResolution?: HomeworkReferenceResolution; libraryDiagrams?: HomeworkLibraryDiagram[];
};
