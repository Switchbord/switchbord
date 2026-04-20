// Mock for next/navigation — used by vitest tests only.
// Explicit return types prevent TS2883 "Procedure not portable" errors
// when this file is included in typecheck scope.
export const useRouter = (): {
	push: (href: string) => void;
	replace: (href: string) => void;
	refresh: () => void;
	back: () => void;
	forward: () => void;
	prefetch: (href: string) => void;
} => ({
	push: () => {},
	replace: () => {},
	refresh: () => {},
	back: () => {},
	forward: () => {},
	prefetch: () => {},
});

export const useSearchParams = (): URLSearchParams =>
	new URLSearchParams();

export const usePathname = (): string => "/";

export const redirect = (_url: string): never => {
	throw new Error("redirect called in test");
};

export const notFound = (): never => {
	throw new Error("notFound called in test");
};

export const useParams = (): Record<string, string> => ({});
