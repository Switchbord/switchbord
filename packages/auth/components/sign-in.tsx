export const SignIn = () => (
	<div className="rounded-3xl border border-white/10 bg-white/5 p-6 text-sm text-slate-200">
		<p className="text-xs uppercase tracking-[0.3em] text-slate-400">Auth</p>
		<h1 className="mt-3 text-2xl font-semibold text-white">Sign in</h1>
		<p className="mt-2 text-slate-300">
			This workspace is wired for internal operator access and Supabase session
			handling. Interactive sign-in remains intentionally narrow while operator
			onboarding, roles, and RLS policies are finalized.
		</p>
	</div>
);
