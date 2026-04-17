     1|import { Badge } from "@repo/design-system/components/ui/badge";
     2|import { Button } from "@repo/design-system/components/ui/button";
     3|import { cn } from "@repo/design-system/lib/utils";
     4|import {
     5|	ArrowRightIcon,
     6|	BookOpenIcon,
     7|	ClockIcon,
     8|	CloudIcon,
     9|	CodeIcon,
    10|	ContainerIcon,
    11|	ExternalLinkIcon,
    12|	GitForkIcon,
    13|	InboxIcon,
    14|	LockIcon,
    15|	MessageSquareIcon,
    16|	RocketIcon,
    17|	ServerIcon,
    18|	StarIcon,
    19|	TerminalIcon,
    20|	WebhookIcon,
    21|	ZapIcon,
    22|} from "lucide-react";
    23|import Link from "next/link";
    24|import { LandingNav } from "@/components/landing-nav";
    25|import { StickyCta } from "@/components/sticky-cta";
    26|import { GitHubStarsBadge } from "@/components/github-stars";
    27|import { SocialProofStrip } from "@/components/social-proof-strip";
    28|
    29|const features = [
    30|	{
    31|		icon: WebhookIcon,
    32|		title: "Webhook-first architecture",
    33|		description:
    34|			"Receive and process WhatsApp webhooks with a durable, type-safe pipeline. No polling, no missed events.",
    35|	},
    36|	{
    37|		icon: MessageSquareIcon,
    38|		title: "Template management & sends",
    39|		description:
    40|			"Register, validate, and send WhatsApp message templates. Full lifecycle management with approval tracking.",
    41|	},
    42|	{
    43|		icon: InboxIcon,
    44|		title: "Operator inbox with realtime",
    45|		description:
    46|			"Live conversation view for your support team. Realtime updates via Supabase subscriptions.",
    47|	},
    48|	{
    49|		icon: ClockIcon,
    50|		title: "Durable outbox queue",
    51|		description:
    52|			"Guaranteed message delivery with a transactional outbox pattern. No messages lost, ever.",
    53|	},
    54|	{
    55|		icon: LockIcon,
    56|		title: "Workspace secrets vault",
    57|		description:
    58|			"Securely store API keys, tokens, and provider credentials per workspace. Encrypted at rest.",
    59|	},
    60|	{
    61|		icon: CloudIcon,
    62|		title: "Self-hosted or cloud",
    63|		description:
    64|			"Run on your own infrastructure with Docker, or use our managed cloud. Your data, your choice.",
    65|	},
    66|];
    67|
    68|const techStack = [
    69|	{ name: "Next.js", href: "https://nextjs.org" },
    70|	{ name: "Supabase", href: "https://supabase.com" },
    71|	{ name: "TypeScript", href: "https://www.typescriptlang.org" },
    72|	{ name: "Tailwind CSS", href: "https://tailwindcss.com" },
    73|	{ name: "shadcn/ui", href: "https://ui.shadcn.com" },
    74|	{ name: "Turborepo", href: "https://turbo.build" },
    75|];
    76|
    77|const inboxContacts = [
    78|	{ name: "Laura Bianchi", preview: "Ciao! Vorrei sapere di più…" },
    79|	{ name: "Marco Rossi", preview: "Grazie mille, a presto!" },
    80|	{ name: "Chiara Verdi", preview: "È ancora disponibile?" },
    81|	{ name: "Giulia Neri", preview: "Perfetto, confermato." },
    82|];
    83|
    84|const HeroMockup = () => (
    85|	<div className="overflow-hidden rounded-xl border border-emerald-500/20 bg-white shadow-[0_24px_80px_-32px_rgba(16,185,129,0.35)]">
    86|		<div className="flex h-8 items-center gap-2 border-b border-border bg-muted/40 px-3">
    87|			<div className="size-2 rounded-full bg-destructive/60" />
    88|			<div className="size-2 rounded-full bg-amber-400/80" />
    89|			<div className="size-2 rounded-full bg-emerald-500/80" />
    90|			<span className="ml-auto font-mono text-[11px] text-muted-foreground">
    91|				app.switchbord.ai/inbox
    92|			</span>
    93|		</div>
    94|		<div className="grid min-h-[360px] grid-cols-[200px_1fr]">
    95|			{/* Inbox list panel */}
    96|			<div className="space-y-1 border-r border-border bg-muted/20 p-2">
    97|				{inboxContacts.map((contact, i) => (
    98|					<div
    99|						key={contact.name}
   100|						className={cn(
   101|							"flex items-center gap-2 rounded-md px-2 py-2 text-xs",
   102|							i === 0 && "bg-background shadow-sm",
   103|						)}
   104|					>
   105|						<div className="flex size-6 items-center justify-center rounded-full bg-emerald-200 text-[10px] font-medium text-emerald-900">
   106|							{contact.name
   107|								.split(" ")
   108|								.map((n) => n[0])
   109|								.join("")
   110|								.slice(0, 2)}
   111|						</div>
   112|						<div className="min-w-0 flex-1">
   113|							<div
   114|								className={cn(
   115|									"truncate",
   116|									i === 0 ? "font-medium" : "text-muted-foreground",
   117|								)}
   118|							>
   119|								{contact.name}
   120|							</div>
   121|							<div className="truncate text-[10px] text-muted-foreground">
   122|								{contact.preview}
   123|							</div>
   124|						</div>
   125|						{i === 0 && (
   126|							<div className="size-1.5 rounded-full bg-emerald-500" />
   127|						)}
   128|					</div>
   129|				))}
   130|			</div>
   131|			{/* Conversation panel */}
   132|			<div className="flex flex-col">
   133|				<div className="border-b border-border px-4 py-2 text-xs font-medium">
   134|					Laura Bianchi
   135|				</div>
   136|				<div className="flex-1 space-y-2 p-4">
   137|					<div className="max-w-[70%] rounded-2xl bg-muted/60 px-3 py-2 text-xs text-foreground/90">
   138|						Ciao! Vorrei sapere il prezzo del tour.
   139|					</div>
   140|					<div className="ml-auto max-w-[70%] rounded-2xl border border-emerald-100 bg-emerald-50 px-3 py-2 text-xs">
   141|						Ciao Laura! Il prezzo è €299 per persona. Vuoi prenotare?
   142|					</div>
   143|					<div className="max-w-[70%] rounded-2xl bg-muted/60 px-3 py-2 text-xs text-foreground/90">
   144|						Sì, grazie! 🌟
   145|					</div>
   146|				</div>
   147|				<div className="flex items-center gap-2 border-t border-border p-3">
   148|					<div className="flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground">
   149|						Type a message…
   150|					</div>
   151|					<div className="flex size-7 items-center justify-center rounded-md bg-emerald-600 text-white">
   152|						→
   153|					</div>
   154|				</div>
   155|			</div>
   156|		</div>
   157|	</div>
   158|);
   159|
   160|const PreviewCard = ({
   161|	label,
   162|	title,
   163|	children,
   164|}: {
   165|	label: string;
   166|	title: string;
   167|	children: React.ReactNode;
   168|}) => (
   169|	<div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md">
   170|		<div className="flex items-center justify-between border-b border-border bg-muted/30 px-4 py-2">
   171|			<span className="text-xs font-medium">{title}</span>
   172|			<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
   173|				{label}
   174|			</span>
   175|		</div>
   176|		<div className="flex h-[240px] flex-col gap-2 p-4">{children}</div>
   177|	</div>
   178|);
   179|
   180|const Page = async () => (
   181|	<div className="min-h-screen bg-background text-foreground">
   182|		<LandingNav />
   183|
   184|		{/* Hero */}
   185|		<section
   186|			id="hero"
   187|			className="relative overflow-hidden border-b border-border"
   188|		>
   189|			<div className="pointer-events-none absolute inset-0 bg-mesh-emerald" />
   190|			<div className="relative mx-auto max-w-6xl px-6 pt-20 pb-24">
   191|			<div className="grid items-center gap-12 lg:grid-cols-12">
   192|				<div className="lg:col-span-5">
   193|					<Badge
   194|						variant="secondary"
   195|						className="mb-5 border border-emerald-500/20 bg-emerald-50 text-emerald-700"
   196|					>
   197|						Open-source WhatsApp ops
   198|					</Badge>
   199|
   200|					<h1 className="text-4xl font-bold tracking-tight sm:text-5xl lg:text-6xl">
   201|						Own your WhatsApp conversations
   202|					</h1>
   203|
   204|					<p className="mt-5 max-w-xl text-lg text-muted-foreground">
   205|						The open-source alternative to respond.io and Charles. Self-host
   206|						or use our cloud. Full control over your messaging infrastructure.
   207|					</p>
   208|
   209|					<div className="mt-8 flex flex-wrap items-center gap-3">
   210|						<Button asChild size="lg">
   211|							<a href="https://app.switchbord.ai/sign-up">
   212|								Get started free
   213|								<ExternalLinkIcon />
   214|							</a>
   215|						</Button>
   216|						<Button asChild size="lg" variant="outline">
   217|							<a href="https://github.com/GBVAI/switchbord">
   218|								<StarIcon />
   219|								Star on GitHub
   220|							</a>
   221|						</Button>
   222|					</div>
   223|
   224|					{/* Live GitHub stars badge */}
   225|					<div className="mt-4">
   226|						<GitHubStarsBadge variant="hero" />
   227|					</div>
   228|
   229|					<div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
   230|						<span className="flex items-center gap-1.5">
   231|							<span className="size-1.5 rounded-full bg-emerald-500" />
   232|							AGPLv3 licensed
   233|						</span>
   234|						<span className="flex items-center gap-1.5">
   235|							<span className="size-1.5 rounded-full bg-emerald-500" />
   236|							Self-host ready
   237|						</span>
   238|						<span className="flex items-center gap-1.5">
   239|							<span className="size-1.5 rounded-full bg-emerald-500" />
   240|							Italian-hosted cloud
   241|						</span>
   242|					</div>
   243|				</div>
   244|
   245|				<div className="lg:col-span-7">
   246|					<HeroMockup />
   247|				</div>
   248|			</div>
   249|			</div>
   250|		</section>
   251|
   252|		{/* Social proof strip — open-source badge, live GitHub stars, tech logos */}
   253|		<SocialProofStrip />
   254|
   255|		{/* Features Grid */}
   256|		<section className="border-b border-border">
   257|			<div className="mx-auto max-w-6xl px-6 py-24">
   258|				<div className="mb-12 text-center">
   259|					<h2 className="text-3xl font-semibold tracking-tight">
   260|						Everything you need for WhatsApp ops
   261|					</h2>
   262|					<p className="mt-3 text-muted-foreground">
   263|						Built for teams that need reliability, control, and transparency.
   264|					</p>
   265|				</div>
   266|
   267|				<div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
   268|					{features.map((feature) => (
   269|						<div
   270|							key={feature.title}
   271|							className="group rounded-lg border border-border bg-card/80 p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
   272|						>
   273|							<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
   274|								<feature.icon className="size-5" />
   275|							</div>
   276|							<h3 className="mt-4 text-base font-semibold">{feature.title}</h3>
   277|							<p className="mt-2 text-sm text-muted-foreground">
   278|								{feature.description}
   279|							</p>
   280|						</div>
   281|					))}
   282|				</div>
   283|			</div>
   284|		</section>
   285|
   286|		{/* See it in action */}
   287|		<section className="border-b border-border bg-muted/20">
   288|			<div className="mx-auto max-w-6xl px-6 py-24">
   289|				<div className="mb-12 text-center">
   290|					<h2 className="text-3xl font-semibold tracking-tight">
   291|						See it in action
   292|					</h2>
   293|					<p className="mt-3 text-muted-foreground">
   294|						A quick peek at the operator experience.
   295|					</p>
   296|				</div>
   297|
   298|				<div className="grid gap-6 md:grid-cols-3">
   299|					<PreviewCard label="inbox" title="Shared inbox">
   300|						{inboxContacts.slice(0, 3).map((c, i) => (
   301|							<div
   302|								key={c.name}
   303|								className={cn(
   304|									"flex items-center gap-2 rounded-md px-2 py-2 text-xs",
   305|									i === 0 && "bg-background shadow-sm",
   306|								)}
   307|							>
   308|								<div className="flex size-6 items-center justify-center rounded-full bg-emerald-200 text-[10px] font-medium text-emerald-900">
   309|									{c.name
   310|										.split(" ")
   311|										.map((n) => n[0])
   312|										.join("")
   313|										.slice(0, 2)}
   314|								</div>
   315|								<div className="min-w-0 flex-1">
   316|									<div
   317|										className={cn(
   318|											"truncate",
   319|											i === 0 ? "font-medium" : "text-muted-foreground",
   320|										)}
   321|									>
   322|										{c.name}
   323|									</div>
   324|									<div className="truncate text-[10px] text-muted-foreground">
   325|										{c.preview}
   326|									</div>
   327|								</div>
   328|							</div>
   329|						))}
   330|					</PreviewCard>
   331|
   332|					<PreviewCard label="broadcasts" title="Broadcast campaigns">
   333|						<div className="space-y-2">
   334|							<div className="rounded-md border border-border bg-background px-3 py-2 text-xs">
   335|								<div className="flex items-center justify-between">
   336|									<span className="font-medium">Spring promo</span>
   337|									<span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] text-emerald-700">
   338|										Sent
   339|									</span>
   340|								</div>
   341|								<div className="mt-1 text-[10px] text-muted-foreground">
   342|									1,284 recipients · 62% read
   343|								</div>
   344|							</div>
   345|							<div className="rounded-md border border-border bg-background px-3 py-2 text-xs">
   346|								<div className="flex items-center justify-between">
   347|									<span className="font-medium">Black Friday warm-up</span>
   348|									<span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] text-amber-700">
   349|										Scheduled
   350|									</span>
   351|								</div>
   352|								<div className="mt-1 text-[10px] text-muted-foreground">
   353|									3,120 recipients · Nov 22, 09:00
   354|								</div>
   355|							</div>
   356|							<div className="rounded-md border border-border bg-background px-3 py-2 text-xs">
   357|								<div className="flex items-center justify-between">
   358|									<span className="font-medium">Abandoned cart</span>
   359|									<span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
   360|										Draft
   361|									</span>
   362|								</div>
   363|								<div className="mt-1 text-[10px] text-muted-foreground">
   364|									Triggered · 24h after exit
   365|								</div>
   366|							</div>
   367|						</div>
   368|					</PreviewCard>
   369|
   370|					<PreviewCard label="settings" title="Workspace settings">
   371|						<div className="space-y-2 text-xs">
   372|							<div className="rounded-md border border-border bg-background px-3 py-2">
   373|								<div className="font-medium">Webhook URL</div>
   374|								<div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
   375|									https://api.switchbord.ai/wh/…
   376|								</div>
   377|							</div>
   378|							<div className="rounded-md border border-border bg-background px-3 py-2">
   379|								<div className="flex items-center justify-between">
   380|									<span className="font-medium">WhatsApp Cloud API</span>
   381|									<span className="size-1.5 rounded-full bg-emerald-500" />
   382|								</div>
   383|								<div className="mt-1 text-[10px] text-muted-foreground">
   384|									Connected · Verified business
   385|								</div>
   386|							</div>
   387|							<div className="rounded-md border border-border bg-background px-3 py-2">
   388|								<div className="flex items-center justify-between">
   389|									<span className="font-medium">Secrets vault</span>
   390|									<span className="text-[10px] text-muted-foreground">
   391|										4 keys
   392|									</span>
   393|								</div>
   394|								<div className="mt-1 text-[10px] text-muted-foreground">
   395|									Encrypted at rest
   396|								</div>
   397|							</div>
   398|						</div>
   399|					</PreviewCard>
   400|				</div>
   401|			</div>
   402|		</section>
   403|
   404|		{/* Docs entry strip */}
   405|		<section className="border-b border-border bg-muted/20">
   406|			<div className="mx-auto max-w-6xl px-6 py-20">
   407|				<div className="mb-10 text-center">
   408|					<h2 className="text-3xl font-semibold tracking-tight">
   409|						Start building in minutes
   410|					</h2>
   411|					<p className="mt-3 text-muted-foreground">
   412|						Everything you need to go from zero to production.
   413|					</p>
   414|				</div>
   415|
   416|				<div className="grid gap-6 sm:grid-cols-3">
   417|					<a
   418|						href="https://docs.switchbord.ai/quickstart"
   419|						className="group flex flex-col rounded-xl border border-border bg-card/80 p-6 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
   420|					>
   421|						<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
   422|							<ZapIcon className="size-5" />
   423|						</div>
   424|						<h3 className="mt-4 text-base font-semibold">Quickstart</h3>
   425|						<p className="mt-2 flex-1 text-sm text-muted-foreground">
   426|							Get from zero to a delivered message in 5 min.
   427|						</p>
   428|						<span className="mt-4 flex items-center gap-1 text-sm font-medium text-emerald-700 transition-gap group-hover:gap-2">
   429|							Read guide <ArrowRightIcon className="size-3.5" />
   430|						</span>
   431|					</a>
   432|
   433|					<a
   434|						href="https://docs.switchbord.ai/api"
   435|						className="group flex flex-col rounded-xl border border-border bg-card/80 p-6 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
   436|					>
   437|						<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
   438|							<TerminalIcon className="size-5" />
   439|						</div>
   440|						<h3 className="mt-4 text-base font-semibold">API Reference</h3>
   441|						<p className="mt-2 flex-1 text-sm text-muted-foreground">
   442|							Full REST API for contacts, messages, and campaigns.
   443|						</p>
   444|						<span className="mt-4 flex items-center gap-1 text-sm font-medium text-emerald-700 transition-gap group-hover:gap-2">
   445|							Explore API <ArrowRightIcon className="size-3.5" />
   446|						</span>
   447|					</a>
   448|
   449|					<a
   450|						href="https://docs.switchbord.ai/self-hosting"
   451|						className="group flex flex-col rounded-xl border border-border bg-card/80 p-6 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
   452|					>
   453|						<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
   454|							<BookOpenIcon className="size-5" />
   455|						</div>
   456|						<h3 className="mt-4 text-base font-semibold">Self-hosting</h3>
   457|						<p className="mt-2 flex-1 text-sm text-muted-foreground">
   458|							Deploy on your infrastructure with Docker Compose.
   459|						</p>
   460|						<span className="mt-4 flex items-center gap-1 text-sm font-medium text-emerald-700 transition-gap group-hover:gap-2">
   461|							Deploy guide <ArrowRightIcon className="size-3.5" />
   462|						</span>
   463|					</a>
   464|				</div>
   465|			</div>
   466|		</section>
   467|
   468|		{/* Open Source Section */}
   469|		<section className="border-b border-border">
   470|			<div className="mx-auto max-w-6xl px-6 py-24">
   471|				<div className="mb-12 text-center">
   472|					<Badge variant="outline" className="mb-4">
   473|						<CodeIcon className="size-3" />
   474|						Open Source
   475|					</Badge>
   476|					<h2 className="text-3xl font-semibold tracking-tight">
   477|						Transparent by default
   478|					</h2>
   479|					<p className="mx-auto mt-3 max-w-2xl text-muted-foreground">
   480|						Switchbord is licensed under AGPLv3. Read every line of code, audit
   481|						the security, and deploy on your own terms.
   482|					</p>
   483|				</div>
   484|
   485|				<div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
   486|					{[
   487|						{
   488|							title: "AGPLv3 Licensed",
   489|							description:
   490|								"Fully open source. Fork it, modify it, contribute back.",
   491|						},
   492|						{
   493|							title: "Self-host with Docker",
   494|							description:
   495|								"One command to run the full stack on your infrastructure.",
   496|						},
   497|						{
   498|							title: "Deploy anywhere",
   499|							description:
   500|								"Vercel + Railway + Supabase. Or bring your own cloud provider.",
   501|						},
   502|						{
   503|							title: "One-click deploy",
   504|							description:
   505|								"Deploy buttons for Railway and Vercel. Up and running in minutes.",
   506|						},
   507|					].map((item) => (
   508|						<div
   509|							key={item.title}
   510|							className="rounded-lg border border-border bg-card/80 p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
   511|						>
   512|							<h3 className="text-sm font-semibold">{item.title}</h3>
   513|							<p className="mt-2 text-sm text-muted-foreground">
   514|								{item.description}
   515|							</p>
   516|						</div>
   517|					))}
   518|				</div>
   519|
   520|				<div className="mt-10 flex flex-wrap items-center justify-center gap-4">
   521|					<Button asChild variant="outline" size="lg">
   522|						<a href="https://github.com/GBVAI/switchbord">
   523|							<GitForkIcon />
   524|							View on GitHub
   525|						</a>
   526|					</Button>
   527|					<Button asChild variant="outline" size="lg">
   528|						<a href="https://docs.switchbord.ai/quickstart">
   529|							<ContainerIcon />
   530|							Self-hosting guide
   531|						</a>
   532|					</Button>
   533|					<Button asChild variant="outline" size="lg">
   534|						<a href="https://railway.com/template/switchbord">
   535|							<RocketIcon />
   536|							Deploy to Railway
   537|						</a>
   538|					</Button>
   539|					<Button asChild variant="outline" size="lg">
   540|						<a href="https://vercel.com/new/clone?repository-url=https://github.com/GBVAI/switchbord">
   541|							<ServerIcon />
   542|							Deploy to Vercel
   543|						</a>
   544|					</Button>
   545|				</div>
   546|			</div>
   547|		</section>
   548|
   549|		{/* Tech Stack */}
   550|		<section className="border-b border-border bg-muted/30">
   551|			<div className="mx-auto max-w-6xl px-6 py-24">
   552|				<div className="text-center">
   553|					<h2 className="text-3xl font-semibold tracking-tight">
   554|						Built with modern tools
   555|					</h2>
   556|					<p className="mt-3 text-muted-foreground">
   557|						A stack you already know and trust.
   558|					</p>
   559|				</div>
   560|
   561|				<div className="mt-10 flex flex-wrap items-center justify-center gap-3">
   562|					{techStack.map((tech) => (
   563|						<Badge
   564|							key={tech.name}
   565|							variant="secondary"
   566|							className="px-4 py-1.5 text-sm"
   567|							asChild
   568|						>
   569|							<a href={tech.href}>{tech.name}</a>
   570|						</Badge>
   571|					))}
   572|				</div>
   573|			</div>
   574|		</section>
   575|
   576|		{/* Footer */}
   577|		<footer className="border-t border-border bg-card/30">
   578|			<div className="mx-auto max-w-6xl px-6 py-14">
   579|				<div className="grid gap-10 md:grid-cols-[1.4fr_repeat(4,1fr)]">
   580|					{/* Col 1 — Wordmark + tagline + social */}
   581|					<div>
   582|						<div className="flex items-center gap-2">
   583|							<span className="text-base font-semibold tracking-tight">
   584|								switchbord
   585|							</span>
   586|						</div>
   587|						<p className="mt-3 max-w-xs text-sm text-muted-foreground">
   588|							The open-source WhatsApp operations platform. Self-host or run on
   589|							our GDPR-compliant EU cloud.
   590|						</p>
   591|					<div className="mt-5 flex items-center gap-3">
   592|						<a
   593|							href="https://github.com/GBVAI/switchbord"
   594|							aria-label="GitHub"
   595|							className="text-muted-foreground transition-colors hover:text-foreground"
   596|						>
   597|							<svg
   598|								role="img"
   599|								aria-label="GitHub"
   600|								viewBox="0 0 24 24"
   601|								className="size-5"
   602|								fill="currentColor"
   603|							>
   604|								<path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.92.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.38-3.87-1.38-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.2 1.77 1.2 1.03 1.77 2.7 1.26 3.36.97.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.7 0-1.26.45-2.29 1.2-3.1-.12-.3-.52-1.49.12-3.11 0 0 .97-.31 3.2 1.18a11.05 11.05 0 0 1 5.82 0c2.22-1.49 3.2-1.18 3.2-1.18.64 1.62.24 2.81.12 3.11.75.81 1.2 1.84 1.2 3.1 0 4.43-2.69 5.41-5.25 5.69.41.36.78 1.06.78 2.14v3.18c0 .31.21.67.8.55A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5z" />
   605|							</svg>
   606|						</a>
   607|						<a
   608|							href="https://twitter.com/switchbordai"
   609|							aria-label="Twitter"
   610|							className="text-muted-foreground transition-colors hover:text-foreground"
   611|						>
   612|							<svg
   613|								role="img"
   614|								aria-label="Twitter"
   615|								viewBox="0 0 24 24"
   616|								className="size-5"
   617|								fill="currentColor"
   618|							>
   619|								<path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
   620|							</svg>
   621|						</a>
   622|					</div>
   623|					{/* Live stars badge */}
   624|					<div className="mt-3">
   625|						<GitHubStarsBadge variant="footer" />
   626|					</div>
   627|					</div>
   628|
   629|					{/* Col 2 — Product */}
   630|					<div>
   631|						<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
   632|							Product
   633|						</h4>
   634|						<ul className="space-y-2 text-sm">
   635|							<li>
   636|								<a
   637|									href="https://app.switchbord.ai/inbox"
   638|									className="text-muted-foreground transition-colors hover:text-foreground"
   639|								>
   640|									Inbox
   641|								</a>
   642|							</li>
   643|							<li>
   644|								<a
   645|									href="https://app.switchbord.ai/templates"
   646|									className="text-muted-foreground transition-colors hover:text-foreground"
   647|								>
   648|									Templates
   649|								</a>
   650|							</li>
   651|							<li>
   652|								<a
   653|									href="https://app.switchbord.ai/broadcasts"
   654|									className="text-muted-foreground transition-colors hover:text-foreground"
   655|								>
   656|									Broadcasts
   657|								</a>
   658|							</li>
   659|							<li>
   660|								<a
   661|									href="https://app.switchbord.ai/campaigns"
   662|									className="text-muted-foreground transition-colors hover:text-foreground"
   663|								>
   664|									Campaigns
   665|								</a>
   666|							</li>
   667|							<li>
   668|								<a
   669|									href="https://app.switchbord.ai/journey"
   670|									className="text-muted-foreground transition-colors hover:text-foreground"
   671|								>
   672|									Journey Editor
   673|								</a>
   674|							</li>
   675|						</ul>
   676|					</div>
   677|
   678|					{/* Col 3 — Developers */}
   679|					<div>
   680|						<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
   681|							Developers
   682|						</h4>
   683|						<ul className="space-y-2 text-sm">
   684|							<li>
   685|								<a
   686|									href="https://docs.switchbord.ai"
   687|									className="text-muted-foreground transition-colors hover:text-foreground"
   688|								>
   689|									Docs
   690|								</a>
   691|							</li>
   692|							<li>
   693|								<a
   694|									href="https://docs.switchbord.ai/api"
   695|									className="text-muted-foreground transition-colors hover:text-foreground"
   696|								>
   697|									API Reference
   698|								</a>
   699|							</li>
   700|							<li>
   701|								<a
   702|									href="https://docs.switchbord.ai/self-hosting"
   703|									className="text-muted-foreground transition-colors hover:text-foreground"
   704|								>
   705|									Self-hosting
   706|								</a>
   707|							</li>
   708|							<li>
   709|								<a
   710|									href="https://github.com/GBVAI/switchbord"
   711|									className="text-muted-foreground transition-colors hover:text-foreground"
   712|								>
   713|									GitHub
   714|								</a>
   715|							</li>
   717|			</ul>
   718|				</div>
   719|
   720|				{/* Col 4 — Company */}
   721|				<div>
   722|					<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
   723|						Company
   724|					</h4>
   725|					<ul className="space-y-2 text-sm">
   726|						<li>
   727|							<Link
   728|								href="/about"
   729|								className="text-muted-foreground transition-colors hover:text-foreground"
   730|							>
   731|								About
   732|							</Link>
   733|						</li>
   734|						<li>
   735|							<Link
   736|								href="/changelog"
   737|								className="text-muted-foreground transition-colors hover:text-foreground"
   738|							>
   739|								Changelog
   740|							</Link>
   741|						</li>
   760|							<li>
   761|								<Link
   762|									href="/security"
   763|									className="text-muted-foreground transition-colors hover:text-foreground"
   764|								>
   765|									Security
   766|								</Link>
   767|							</li>
   768|							<li>
   769|								<a
   770|									href="https://github.com/GBVAI/switchbord"
   771|									className="text-muted-foreground transition-colors hover:text-foreground"
   772|								>
   773|									Open Source
   774|								</a>
   775|							</li>
   776|						</ul>
   777|					</div>
   778|
   779|					{/* Col 5 — Compare */}
   780|					<div>
   781|						<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
   782|							Compare
   783|						</h4>
   784|						<ul className="space-y-2 text-sm">
   785|							{/* TODO: /compare/* pages not yet implemented */}
   786|							<li>
   787|								<a
   788|									href="#"
   789|									className="text-muted-foreground transition-colors hover:text-foreground"
   790|								>
   791|									vs respond.io
   792|								</a>
   793|							</li>
   794|							<li>
   795|								<a
   796|									href="#"
   797|									className="text-muted-foreground transition-colors hover:text-foreground"
   798|								>
   799|									vs Sinch
   800|								</a>
   801|							</li>
   802|							<li>
   803|								<a
   804|									href="#"
   805|									className="text-muted-foreground transition-colors hover:text-foreground"
   806|								>
   807|									vs Superchat
   808|								</a>
   809|							</li>
   810|						</ul>
   811|					</div>
   812|				</div>
   813|
   814|				<div className="mt-10 flex flex-col items-start justify-between gap-3 border-t border-border pt-6 text-xs text-muted-foreground sm:flex-row sm:items-center">
   815|					<span>
   816|						© {new Date().getFullYear()} Switchbord · MIT / AGPLv3 licensed
   817|					</span>
   818|					<span>Made with care in Italy 🇮🇹</span>
   819|				</div>
   820|			</div>
   821|		</footer>
   822|
   823|		<StickyCta />
   824|	</div>
   825|);
   826|
   827|export default Page;
   828|