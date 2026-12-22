import { brands } from "./icons.generated";

export function getBrandChunk(key: string): string {
	return brands[key]!;
}
