export const AuthWordmark = () => (
	<div className="flex justify-center pb-2">
		{/* biome-ignore lint/performance/noImgElement: static auth-shell brand asset from the app public directory. */}
		<img
			src="/switchbord_wordmark_transparent.png"
			alt="Switchbord"
			className="h-8 w-auto dark:hidden"
		/>
		{/* biome-ignore lint/performance/noImgElement: dark-mode variant of the static auth-shell brand asset. */}
		<img
			src="/switchbord_wordmark_transparent_white.png"
			alt=""
			aria-hidden="true"
			className="hidden h-8 w-auto dark:block"
		/>
	</div>
);
