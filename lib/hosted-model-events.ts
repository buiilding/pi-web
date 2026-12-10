import type { AssistantMessageEvent, PiMessagesEvent } from "@earendil-works/pi-ai";

/** Convert Pi's in-process stream events into the gateway's wire format. */
export function toHostedModelEvent(event: AssistantMessageEvent): PiMessagesEvent {
  switch (event.type) {
    case "start":
      return { type: "start" };
    case "text_start":
    case "thinking_start":
      return { type: event.type, contentIndex: event.contentIndex };
    case "text_delta":
    case "thinking_delta":
    case "toolcall_delta":
      return { type: event.type, contentIndex: event.contentIndex, delta: event.delta };
    case "text_end": {
      const block = event.partial.content[event.contentIndex];
      return { type: event.type, contentIndex: event.contentIndex, content: event.content,
        ...(block?.type === "text" && block.textSignature ? { contentSignature: block.textSignature } : {}) };
    }
    case "thinking_end": {
      const block = event.partial.content[event.contentIndex];
      return { type: event.type, contentIndex: event.contentIndex, content: event.content,
        ...(block?.type === "thinking" && block.thinkingSignature ? { contentSignature: block.thinkingSignature } : {}),
        ...(block?.type === "thinking" && block.redacted !== undefined ? { redacted: block.redacted } : {}) };
    }
    case "toolcall_start": {
      const block = event.partial.content[event.contentIndex];
      if (!block || block.type !== "toolCall") throw new Error("Missing tool call in model stream");
      return { type: event.type, contentIndex: event.contentIndex, id: block.id, toolName: block.name };
    }
    case "toolcall_end":
      return { type: event.type, contentIndex: event.contentIndex, toolCall: event.toolCall };
    case "done":
      if (event.reason === "deferred") throw new Error("Deferred model responses are not supported by pi-messages");
      return { type: "done", reason: event.reason, usage: event.message.usage,
        responseId: event.message.responseId, responseModel: event.message.responseModel,
        providerThinkingLevel: event.message.providerThinkingLevel };
    case "error":
      return { type: "error", reason: event.reason, usage: event.error.usage,
        errorMessage: event.error.errorMessage, responseId: event.error.responseId,
        responseModel: event.error.responseModel, providerThinkingLevel: event.error.providerThinkingLevel };
  }
}
