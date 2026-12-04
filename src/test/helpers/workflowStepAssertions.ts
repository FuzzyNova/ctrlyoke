import * as assert from "assert";
import type {
  PromptStep,
  SubWorkflowStep,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import { isPromptStep, isSubWorkflowStep } from "../../types/CtrlYokeTypes";

export function workflowStep(step: WorkflowStep | undefined): SubWorkflowStep {
  assert.ok(step && isSubWorkflowStep(step), "Expected a workflow wrapper");
  return step;
}

export function promptStep(step: WorkflowStep | undefined): PromptStep {
  assert.ok(step && isPromptStep(step), "Expected a prompt step");
  return step;
}
