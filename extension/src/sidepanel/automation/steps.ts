// What the forms and the chat need to know about a playbook's steps.
import { classifyStepRisk } from "../../content/hitl-detect";
import type { PlaybookStep } from "../automation-types";

/** What can be changed about a step without losing what else is known of it. */
export const EDITABLE: Readonly<Record<string, ReadonlyArray<readonly ["find" | "text" | "option" | "url" | "key", string]>>> = {
  navigate: [["url", "열 주소"]],
  click: [["find", "누를 항목"]],
  fill: [["find", "입력할 칸"], ["text", "입력할 내용"]],
  select: [["find", "고를 곳"], ["option", "고를 값"]],
  press: [["key", "누를 키"]],
};

/** What is still missing before a step can run: where it goes, or which key it presses. A text may be left empty on purpose. */
export const missingIn = (step: PlaybookStep) => EDITABLE[step.tool]?.find(([field]) => field !== "text" && field !== "option" && !step[field]?.trim())?.[1];

/** The values the steps ask for, written as {{name}}. What an earlier step has read, {{steps.name}}, is not asked of anyone. */
export const valuesIn = (steps: PlaybookStep[]) => new Set(steps.flatMap(step => [step.find, step.text, step.option, step.url].flatMap(text => [...(text ?? "").matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map(found => found[1]!))).filter(name => !name.startsWith("steps.")));

/** A new name can mean another risk, but a control the recorder saw submit a form still does. */
export function rejudged(step: PlaybookStep, was: PlaybookStep): PlaybookStep {
  if (step.find === was.find && step.key === was.key) return step;
  const seen = was.highRisk && !classifyStepRisk({ ...was, highRisk: false });
  return { ...step, highRisk: seen || classifyStepRisk({ ...step, highRisk: false }) !== null };
}
