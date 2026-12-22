/**
 * @opal/canvas-spec: the `mewdraw: model/v1` diagram spec.
 *
 * This entry is dependency-free and safe for the main bundle: types, the JSON Schema and the
 * validator. YAML parsing and scene conversion are separate entries so their libraries load lazily:
 *   `@opal/canvas-spec/yaml`   parseSpecYaml (js-yaml)
 *   `@opal/canvas-spec/scene`  specToScene (dagre)
 */
export * from "./types";
export { formatErrors, specSchema, validateSpec } from "./validate";
