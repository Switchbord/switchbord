import type { ReactNode } from "react";

interface UnauthenticatedLayoutProperties {
	readonly children: ReactNode;
}

const UnauthenticatedLayout = ({
	children,
}: UnauthenticatedLayoutProperties) => (
	<main className="min-h-screen bg-slate-950 px-6 py-16 text-slate-100">
		<div className="mx-auto max-w-xl">{children}</div>
	</main>
);

export default UnauthenticatedLayout;
