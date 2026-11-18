// RED stub (BORD-1112 PR C): signatures only, implementation follows the tests.
export interface ZipEntry {
	name: string;
	data: Uint8Array;
}
export const crc32 = (_data: Uint8Array): number => {
	throw new Error("not implemented");
};
export const createDeterministicZip = (_entries: ZipEntry[]): Buffer => {
	throw new Error("not implemented");
};
export const bundle = async (): Promise<Uint8Array> => {
	throw new Error("not implemented");
};
