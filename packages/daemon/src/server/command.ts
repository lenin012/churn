import { PROMPT_KEYS, type CommandRequest } from "@sf/contracts";

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: Fields, ...names: string[]) => names.every((name) => typeof value[name] === "string");
const optionalString = (value: unknown) => value === undefined || typeof value === "string";

function isControl(control: unknown): boolean {
  if (!isObject(control)) return false;
  switch (control.type) {
    case "steer":
      return strings(control, "text");
    case "retry":
      return optionalString(control.note);
    case "pause":
    case "resume":
    case "cancel":
      return true;
    default:
      return false;
  }
}

function isCommand(command: unknown): boolean {
  if (!isObject(command)) return false;
  switch (command.type) {
    case "work.create":
      return strings(command, "factory", "title", "body");
    case "item.control":
      return strings(command, "item") && isControl(command.control);
    case "gate.answer":
      return strings(command, "item", "key", "answer") && optionalString(command.note);
    case "prompt.answer":
      return (
        strings(command, "item", "run") &&
        optionalString(command.key) &&
        Array.isArray(command.keys) &&
        command.keys.every((key) => PROMPT_KEYS.includes(key))
      );
    case "room.say":
      return strings(command, "factory", "text") && optionalString(command.item);
    case "definition.apply":
      return strings(command, "factory", "hash");
    default:
      return false;
  }
}

export function parseCommandRequest(body: string): CommandRequest | undefined {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!isObject(value) || typeof value.id !== "string" || value.id === "" || !isCommand(value.command)) return undefined;
  return value as unknown as CommandRequest;
}
