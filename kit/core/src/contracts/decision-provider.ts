import { z } from 'zod';

import { IntentStateDefSchema, IntentStateIdSchema } from './brand-config.js';
import { CandidateIdSchema, CopySlotIdSchema, CopyVariantIdSchema } from './page-manifest.js';

export const ClassifyRequestSchema = z.object({
  clientId: z.string(),
  configVersion: z.string(),
  states: z.array(IntentStateDefSchema.pick({ id: true, testSentence: true })),
  signals: z.array(z.object({ id: z.string(), value: z.string(), meaning: z.string() })),
});
export type ClassifyRequest = z.infer<typeof ClassifyRequestSchema>;

export const ClassifyResultSchema = z.object({
  state: IntentStateIdSchema,
  probabilities: z.record(IntentStateIdSchema, z.number()),
  certainty: z.number().min(0).max(1),
  usage: z.object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
  }).strict().optional(),
});
export type ClassifyResult = z.infer<typeof ClassifyResultSchema>;

export const ChoiceQuestionSchema = z.object({
  id: z.string(),
  context: z.object({ pageType: z.string(), state: IntentStateIdSchema, stateSentence: z.string() }),
  options: z.array(z.object({ id: z.string(), description: z.string() })).min(2),
});
export type ChoiceQuestion<O extends string = string> = O extends string ? Omit<z.infer<typeof ChoiceQuestionSchema>, 'options'> & { options: { id: O; description: string }[] } : never;

export const CandidateQuestionSchema = ChoiceQuestionSchema.extend({ kind: z.literal('candidate') });
export type CandidateQuestion = z.infer<typeof CandidateQuestionSchema>;
export const CopyQuestionSchema = ChoiceQuestionSchema.extend({ kind: z.literal('copy'), slot: CopySlotIdSchema });
export type CopyQuestion = z.infer<typeof CopyQuestionSchema>;

export const ChoiceAnswerSchema = z.object({ id: z.string(), choice: z.string(), probabilities: z.record(z.string(), z.number()) });
export type ChoiceAnswer<O extends string = string> = O extends string ? Omit<z.infer<typeof ChoiceAnswerSchema>, 'choice' | 'probabilities'> & { choice: O; probabilities: Record<O, number> } : never;

export const ScoreQuestionSchema = z.object({ id: z.string(), subject: z.string(), levels: z.array(z.string()), context: z.record(z.string(), z.string()) });
export type ScoreQuestion = z.infer<typeof ScoreQuestionSchema>;
export const ScoreAnswerSchema = z.object({ id: z.string(), level: z.string(), probabilities: z.record(z.string(), z.number()) });
export type ScoreAnswer = z.infer<typeof ScoreAnswerSchema>;

// 04-contracts.md:265-267: one unit is one provider call attempt. The compile
// boundary reserves the worst case atomically before each batched call.
export const BudgetHandleSchema = z.object({
  reserve: z.function({ input: [z.number().int().positive()], output: z.promise(z.boolean()) }),
});
export interface BudgetHandle {
  reserve(units: number): Promise<boolean>;
}
export const CallOptionsSchema = z.object({ timeoutMs: z.number().positive(), signal: z.instanceof(AbortSignal).optional(), budget: BudgetHandleSchema });
export type CallOptions = z.infer<typeof CallOptionsSchema>;

export const ProviderFailureSchema = z.enum(['timeout', 'aborted', 'provider_failed', 'invalid_output', 'budget_refused']);
export type ProviderFailure = z.infer<typeof ProviderFailureSchema>;

export const ClassifyMethodSchema = z.function({
  input: [ClassifyRequestSchema, CallOptionsSchema],
  output: z.promise(ClassifyResultSchema),
});
export type ClassifyMethod = z.infer<typeof ClassifyMethodSchema>;
export const ChooseMethodSchema = z.function({
  input: [z.array(ChoiceQuestionSchema), CallOptionsSchema],
  output: z.promise(z.array(ChoiceAnswerSchema)),
});
export type ChooseMethod = z.infer<typeof ChooseMethodSchema>;
export const ScoreMethodSchema = z.function({
  input: [z.array(ScoreQuestionSchema), CallOptionsSchema],
  output: z.promise(z.array(ScoreAnswerSchema)),
});
export type ScoreMethod = z.infer<typeof ScoreMethodSchema>;

export const DecisionProviderSchema = z.object({
  id: z.string(),
  version: z.string(),
  classify: ClassifyMethodSchema,
  choose: ChooseMethodSchema,
  score: ScoreMethodSchema,
});
export type DecisionProvider = z.infer<typeof DecisionProviderSchema>;

export const CandidateIdChoiceQuestionSchema = ChoiceQuestionSchema.extend({ options: z.array(z.object({ id: CandidateIdSchema, description: z.string() })) });
export const CopyVariantIdChoiceQuestionSchema = ChoiceQuestionSchema.extend({ options: z.array(z.object({ id: CopyVariantIdSchema, description: z.string() })) });
