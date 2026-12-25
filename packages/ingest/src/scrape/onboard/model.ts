/** Shared by the page and the PDF proposals (ADR-027): one model, structured output. */

export const ONBOARD_MODEL = 'gemini-4-carbon';

/** Interactions API request the onboard wrapper sends. Tests mock this shape. */
export interface InteractionParams {
  model: typeof ONBOARD_MODEL;
  system_instruction: string;
  input: string;
  store: false;
  response_format: {
    type: 'text';
    mime_type: 'application/json';
    schema: Record<string, unknown>;
  };
  generation_config: {
    max_output_tokens: number;
    thinking_level: 'high';
  };
}

/** The fields the proposal reads from an Interactions API response. */
export interface Message {
  model?: string | null | undefined;
  status?: string | null | undefined;
  output_text?: string | null | undefined;
  usage?:
    | {
        total_input_tokens?: number | null | undefined;
        total_output_tokens?: number | null | undefined;
      }
    | null
    | undefined;
}

export type Create = (params: InteractionParams) => Promise<Message>;

export const str = { type: 'string' } as const;
export const int = { type: 'integer' } as const;
export const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export function askModel(
  create: Create,
  input: { system: string; schema: unknown; content: string },
): Promise<Message> {
  return create({
    model: ONBOARD_MODEL,
    system_instruction: input.system,
    input: input.content,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: input.schema as Record<string, unknown>,
    },
    generation_config: {
      max_output_tokens: 16000,
      thinking_level: 'high',
    },
  });
}

/** The structured answer; a refusal or a cut-off answer is an error, not an empty answer. */
export function answerOf(message: Message): unknown {
  if (message.status === 'incomplete') throw new Error('onboard answer was cut off');
  if (message.status !== 'completed') throw new Error('onboard model refused');
  const text = message.output_text?.trim() ?? '';
  if (text === '') throw new Error('onboard model refused');
  return JSON.parse(text) as unknown;
}

/** The model id stored on the proposal; the request id if the response omitted it. */
export function modelOf(message: Message): string {
  const id = message.model?.trim() ?? '';
  return id === '' ? ONBOARD_MODEL : id;
}

export function usageOf(messages: readonly Message[]): {
  inputTokens: number;
  outputTokens: number;
} {
  return {
    inputTokens: messages.reduce((sum, m) => sum + (m.usage?.total_input_tokens ?? 0), 0),
    outputTokens: messages.reduce((sum, m) => sum + (m.usage?.total_output_tokens ?? 0), 0),
  };
}
