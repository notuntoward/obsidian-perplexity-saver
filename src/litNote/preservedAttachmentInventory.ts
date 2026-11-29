export interface PreservedAttachmentSnapshot {
	notePath: string;
	itemkey?: string;
	libraryURI?: string;
	preservedKeys?: unknown;
	preservedCopies?: unknown;
}

let inventory: PreservedAttachmentSnapshot[] | undefined;

export function isPreservedAttachmentSnapshot(value: unknown): value is PreservedAttachmentSnapshot {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	return typeof record.notePath === "string" && !!record.notePath &&
		!/^(?:[a-z]:|[/\\])/i.test(record.notePath) &&
		!record.notePath.split(/[/\\]/).includes("..") &&
		(record.itemkey === undefined || typeof record.itemkey === "string") &&
		(record.libraryURI === undefined || typeof record.libraryURI === "string") &&
		(Object.hasOwn(record, "preservedKeys") || Object.hasOwn(record, "preservedCopies"));
}

export function setPreservedAttachmentInventory(snapshots: PreservedAttachmentSnapshot[]): void {
	inventory = snapshots.slice();
}

export function getPreservedAttachmentInventory(): readonly PreservedAttachmentSnapshot[] | undefined {
	return inventory;
}

export function preservedCopiesForNote(
	itemkey: string | undefined,
	libraryURI: string | undefined
): unknown[] {
	if (!itemkey || !libraryURI) return [];
	return (inventory ?? []).flatMap((record) =>
		record.itemkey === itemkey && record.libraryURI === libraryURI &&
		Array.isArray(record.preservedCopies)
			? record.preservedCopies as unknown[]
			: []
	);
}

export function resetPreservedAttachmentInventory(): void {
	inventory = undefined;
}
