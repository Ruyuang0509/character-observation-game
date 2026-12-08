import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import formatsModule from "ajv-formats";

import contractSchema from "./generated/cog-contracts.v1.schema.json" with { type: "json" };
import type {
  ActionProposal,
  AmbientLine,
  CommitResult,
  DecisionContext,
  ErrorResponse,
  ModelOutput,
  OpeningHook,
  OpeningHookMystery,
  PersonaLevel,
  PersonaPack,
  PersonaParams,
  PersonaSetup,
  ReactionLibrary,
  ReactionLine,
  SaveSnapshot,
} from "./generated/contract-types.js";

export type ContractDefinitionName = keyof typeof contractSchema.$defs;

const ajv = new Ajv2020({
  allErrors: true,
  allowUnionTypes: true,
  strict: true,
});
ajv.addKeyword({ keyword: "x-origin", schemaType: "string" });
formatsModule.default(ajv);
ajv.addSchema(contractSchema);

export const contractDefinitionNames = Object.freeze(
  Object.keys(contractSchema.$defs) as ContractDefinitionName[],
);

const validators = Object.fromEntries(
  contractDefinitionNames.map((definitionName) => [
    definitionName,
    ajv.getSchema(contractSchema.$id + "#/$defs/" + definitionName) ??
      ajv.compile({ $ref: contractSchema.$id + "#/$defs/" + definitionName }),
  ]),
) as Readonly<Record<ContractDefinitionName, ValidateFunction<unknown>>>;

export function validatorFor<T = unknown>(
  definitionName: ContractDefinitionName,
): ValidateFunction<T> {
  return validators[definitionName] as ValidateFunction<T>;
}

export function validateContract<T = unknown>(
  definitionName: ContractDefinitionName,
  value: unknown,
): value is T {
  return validatorFor<T>(definitionName)(value);
}

export const decisionContextValidator = validatorFor<DecisionContext>("DecisionContext");
export const modelOutputValidator = validatorFor<ModelOutput>("ModelOutput");
export const actionProposalValidator = validatorFor<ActionProposal>("ActionProposal");
export const commitResultValidator = validatorFor<CommitResult>("CommitResult");
export const errorResponseValidator = validatorFor<ErrorResponse>("ErrorResponse");
export const saveSnapshotValidator = validatorFor<SaveSnapshot>("SaveSnapshot");
export const personaLevelValidator = validatorFor<PersonaLevel>("PersonaLevel");
export const personaParamsValidator = validatorFor<PersonaParams>("PersonaParams");
export const reactionLineValidator = validatorFor<ReactionLine>("ReactionLine");
export const reactionLibraryValidator = validatorFor<ReactionLibrary>("ReactionLibrary");
export const personaPackValidator = validatorFor<PersonaPack>("PersonaPack");
export const personaSetupValidator = validatorFor<PersonaSetup>("PersonaSetup");
export const openingHookValidator = validatorFor<OpeningHook>("OpeningHook");
export const openingHookMysteryValidator =
  validatorFor<OpeningHookMystery>("OpeningHookMystery");
export const ambientLineValidator = validatorFor<AmbientLine>("AmbientLine");
