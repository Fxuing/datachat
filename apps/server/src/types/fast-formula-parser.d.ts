declare module "fast-formula-parser" {
  export interface FormulaErrorInstance extends Error {
    readonly error: string;
    readonly name: string;
    equals(err: unknown): boolean;
    toString(): string;
  }

  export interface FormulaErrorConstructor {
    new (error: string, msg?: string, details?: unknown): FormulaErrorInstance;
    DIV0: FormulaErrorInstance;
    NA: FormulaErrorInstance;
    NAME: FormulaErrorInstance;
    NULL: FormulaErrorInstance;
    NUM: FormulaErrorInstance;
    REF: FormulaErrorInstance;
    VALUE: FormulaErrorInstance;
    NOT_IMPLEMENTED(functionName: string): FormulaErrorInstance;
    TOO_MANY_ARGS(functionName: string): FormulaErrorInstance;
    ARG_MISSING(args?: unknown[]): FormulaErrorInstance;
  }

  export interface CellPosition {
    sheet?: string;
    row: number;
    col: number;
  }

  export interface RangeRef {
    sheet?: string;
    from: { row: number; col: number };
    to: { row: number; col: number };
  }

  export interface WrappedFunctionArg {
    value: unknown;
    isArray: boolean;
    isRangeRef?: boolean;
    isCellRef?: boolean;
    omitted?: boolean;
  }

  export interface FormulaTypes {
    NUMBER: number;
    ARRAY: number;
    BOOLEAN: number;
    STRING: number;
    RANGE_REF: number;
    CELL_REF: number;
    COLLECTIONS: number;
    NUMBER_NO_BOOLEAN: number;
  }

  export interface FormulaHelpersStatic {
    accept(
      arg: WrappedFunctionArg | unknown,
      type?: number | null,
      defValue?: unknown,
      isArray?: boolean,
      allowReference?: boolean,
    ): unknown;
    flattenDeep<T = unknown>(arr: unknown[]): T[];
    flattenParams(
      params: WrappedFunctionArg[],
      valueType: number | null,
      allowUnion: boolean,
      hook: (item: unknown, info: { isLiteral: boolean }) => void,
      defValue?: unknown,
      minSize?: number,
    ): void;
  }

  export interface FormulaParserConfig {
    onCell?: (ref: CellPosition) => unknown;
    onRange?: (ref: RangeRef) => unknown[][];
    onVariable?: (name: string, sheetName?: string, position?: CellPosition) => unknown;
    functions?: Record<string, (...args: WrappedFunctionArg[]) => unknown>;
    functionsNeedContext?: Record<string, (...args: unknown[]) => unknown>;
  }

  export default class FormulaParser {
    static FormulaError: FormulaErrorConstructor;
    static FormulaHelpers: FormulaHelpersStatic;
    static Types: FormulaTypes;
    constructor(config?: FormulaParserConfig, isTest?: boolean);
    parse(formula: string, position?: CellPosition, allowReturnArray?: boolean): unknown;
  }
}
