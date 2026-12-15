export function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function formatTime(iso: string): string {
	return new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
}
