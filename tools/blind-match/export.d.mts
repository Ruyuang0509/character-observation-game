export interface BlindMatchProfileIdentity {
  readonly character_id: string;
  readonly name: string;
}

export interface BlindMatchExportOptions {
  readonly inputPath: string;
  readonly outputDirectory: string;
  readonly fromTick: number;
  readonly hours?: number;
  readonly viewers?: number;
  readonly seed?: string;
}

export interface BlindMatchAnswerKey {
  readonly format_version: "blind-match.v1";
  readonly input_file_hash: string;
  readonly window: {
    readonly from_tick: number;
    readonly to_tick_exclusive: number;
    readonly hours: number;
  };
  readonly seed: string;
  readonly viewers: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface BlindMatchExportResult {
  readonly outputDirectory: string;
  readonly files: readonly string[];
  readonly answerKey: BlindMatchAnswerKey;
}

export function assertNoIdentityLeaks(
  files: ReadonlyMap<string, string>,
  profiles: readonly BlindMatchProfileIdentity[],
): void;

export function exportBlindMatch(
  options: BlindMatchExportOptions,
): Promise<BlindMatchExportResult>;

export function parseCliArguments(argv: readonly string[]):
  | { readonly help: true }
  | ({ readonly help: false } & Required<BlindMatchExportOptions>);
