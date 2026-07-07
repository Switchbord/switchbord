import {
	escapeHtml,
	escapeScriptString,
	getWidgetDisplay,
	getWidgetRequestOrigin,
	loadEmbeddableWidget,
	widgetHtmlResponse,
} from "../shared";

const renderFrameHtml = (input: {
	readonly slug: string;
	readonly channelId: string;
	readonly title: string;
	readonly welcomeMessage: string;
	readonly accent: string;
	readonly embedded: boolean;
	readonly embedOrigin: string | null;
	readonly directChat: boolean;
}) => {
	const apiBase = `/api/v1/widgets/${encodeURIComponent(input.slug)}`;
	const directLink = `/chat/${encodeURIComponent(input.slug)}`;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(input.title)}</title>
<style>
:root{color-scheme:light;--accent:${escapeHtml(input.accent)};--border:#e5e7eb;--muted:#6b7280;--bg:#ffffff;--soft:#f9fafb;--text:#111827;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
*{box-sizing:border-box}body{margin:0;background:${input.embedded ? "transparent" : "#f3f4f6"};color:var(--text)}button,input,textarea{font:inherit}.shell{height:100vh;min-height:520px;display:flex;align-items:${input.embedded ? "stretch" : "center"};justify-content:center;padding:${input.embedded ? "0" : "24px"}}.panel{width:100%;max-width:${input.embedded ? "none" : "420px"};height:${input.embedded ? "100vh" : "min(720px,calc(100vh - 48px))"};display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--border);border-radius:${input.embedded ? "18px" : "24px"};background:var(--bg);box-shadow:0 24px 80px rgba(15,23,42,.16)}.header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 18px;background:var(--accent);color:white}.title{font-size:15px;font-weight:700}.subtitle{font-size:12px;opacity:.86}.status{display:inline-flex;align-items:center;gap:6px;font-size:12px}.status:before{content:"";width:8px;height:8px;border-radius:999px;background:#34d399;box-shadow:0 0 0 3px rgba(52,211,153,.22)}.messages{flex:1;overflow:auto;padding:18px;background:linear-gradient(180deg,#fff,var(--soft));display:flex;flex-direction:column;gap:10px}.empty{margin:auto 0;text-align:center;color:var(--muted);font-size:14px}.bubble{max-width:84%;border:1px solid var(--border);border-radius:16px;padding:10px 12px;background:white;font-size:14px;line-height:1.45;box-shadow:0 3px 12px rgba(15,23,42,.04)}.bubble.inbound{align-self:flex-end;background:color-mix(in srgb,var(--accent) 10%,white);border-color:color-mix(in srgb,var(--accent) 24%,white)}.bubble.outbound{align-self:flex-start}.bubble .meta{margin-top:5px;font-size:11px;color:var(--muted)}.composer{border-top:1px solid var(--border);padding:12px;background:white}.composer form{display:flex;gap:8px}.composer textarea{min-height:44px;max-height:92px;resize:vertical;flex:1;border:1px solid var(--border);border-radius:14px;padding:11px 12px;outline:none}.composer textarea:focus{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 18%,transparent)}.composer button{border:0;border-radius:14px;padding:0 15px;background:var(--accent);color:white;font-weight:700;cursor:pointer}.composer button:disabled{opacity:.6;cursor:not-allowed}.error{display:none;margin-bottom:8px;border:1px solid #fecaca;border-radius:12px;background:#fef2f2;color:#991b1b;padding:8px 10px;font-size:12px}.direct{font-size:12px;color:rgba(255,255,255,.82);text-decoration:none}.offline .status:before{background:#fbbf24}.hidden{display:none}
</style>
</head>
<body>
<div class="shell">
  <section class="panel" aria-label="${escapeHtml(input.title)}">
    <header class="header">
      <div><div class="title">${escapeHtml(input.title)}</div><div class="subtitle">${escapeHtml(input.welcomeMessage)}</div></div>
      <div><div class="status" id="status">Online</div>${input.embedded ? `<a class="direct" target="_blank" rel="noreferrer" href="${escapeHtml(directLink)}">Open</a>` : ""}</div>
    </header>
    <main class="messages" id="messages"><p class="empty" id="empty">${escapeHtml(input.welcomeMessage)}</p></main>
    <footer class="composer">
      <div class="error" id="error"></div>
      <form id="form"><textarea id="text" autocomplete="off" placeholder="Write a message…" aria-label="Message"></textarea><button id="send" type="submit">Send</button></form>
    </footer>
  </section>
</div>
<script>
(function(){
  var slug=${escapeScriptString(input.slug)};
  var channelId=${escapeScriptString(input.channelId)};
  var apiBase=${escapeScriptString(apiBase)};
  var embedOrigin=${escapeScriptString(input.embedOrigin ?? "")};
  var directChat=${input.directChat ? "true" : "false"};
  var sessionKey='switchbord.widget.'+slug+'.session';
  var visitorKey='switchbord.widget.'+slug+'.visitor';
  var state={session:null,messages:[],open:directChat,visitor:null,unread:0,seen:{},seeded:false};
  var messagesEl=document.getElementById('messages');
  var emptyEl=document.getElementById('empty');
  var errorEl=document.getElementById('error');
  var form=document.getElementById('form');
  var textEl=document.getElementById('text');
  var sendEl=document.getElementById('send');
  function post(type,payload){try{var targetOrigin=embedOrigin||(directChat?window.location.origin:'');if(!targetOrigin||parent===window){return;}parent.postMessage({source:'switchbord-widget-frame',type:type,payload:payload||{}},targetOrigin);}catch(_){}}
  function showError(message){errorEl.textContent=message;errorEl.style.display='block';post('error',{message:message});}
  function clearError(){errorEl.textContent='';errorEl.style.display='none';}
  function safeJson(response){return response.json().catch(function(){return {};});}
  function widgetHeaders(session){var headers={'content-type':'application/json'};if(session&&session.sessionToken){headers['x-switchbord-session-token']=session.sessionToken;}if(embedOrigin){headers['x-switchbord-widget-origin']=embedOrigin;}if(directChat){headers['x-switchbord-direct-chat']='1';}return headers;}
  function saveSession(session){state.session=session;try{localStorage.setItem(sessionKey,JSON.stringify(session));}catch(_){}}
  function readSession(){try{return JSON.parse(localStorage.getItem(sessionKey)||'null');}catch(_){return null;}}
  function readVisitor(){try{var found=JSON.parse(localStorage.getItem(visitorKey)||'null');if(found&&found.anonymousId){return found;}}catch(_){}var created={anonymousId:'anon-'+Date.now()+'-'+Math.random().toString(16).slice(2)};try{localStorage.setItem(visitorKey,JSON.stringify(created));}catch(_){}return created;}
  function saveVisitor(visitor){state.visitor=visitor;try{localStorage.setItem(visitorKey,JSON.stringify(visitor));}catch(_){}}
  function render(){messagesEl.querySelectorAll('.bubble').forEach(function(node){node.remove();});emptyEl.classList.toggle('hidden',state.messages.length>0);state.messages.forEach(function(message){var bubble=document.createElement('article');bubble.className='bubble '+(message.direction==='inbound'?'inbound':'outbound');var text=document.createElement('div');text.textContent=message.text||'';bubble.appendChild(text);var meta=document.createElement('div');meta.className='meta';meta.textContent=message.direction==='inbound'?'You':(typeof message.authorLabel==='string'&&message.authorLabel.trim()?message.authorLabel.trim():'Team');bubble.appendChild(meta);messagesEl.appendChild(bubble);});messagesEl.scrollTop=messagesEl.scrollHeight;}
  function updateUnread(){var added=0;state.messages.forEach(function(message){if(!message||!message.id){return;}var id=String(message.id);if(state.seen[id]){return;}state.seen[id]=true;if(message.direction!=='inbound'&&state.seeded&&!state.open){added+=1;}});if(!state.seeded){state.seeded=true;}if(added>0&&!state.open){state.unread+=added;post('unread',{count:state.unread});}}
  function markAllRead(){state.unread=0;state.messages.forEach(function(message){if(message&&message.id){state.seen[String(message.id)]=true;}});post('unread',{count:0});}
  function ensureSession(){if(state.session){return Promise.resolve(state.session);}var cached=readSession();if(cached&&cached.sessionId&&cached.sessionToken){state.session=cached;return Promise.resolve(cached);}var visitor=state.visitor||readVisitor();state.visitor=visitor;return fetch(apiBase+'/sessions',{method:'POST',headers:widgetHeaders(),body:JSON.stringify({pageUrl:location.href,anonymousId:visitor.anonymousId,visitorId:visitor.anonymousId})}).then(safeJson).then(function(body){if(!body.data){throw new Error(body.error||'Could not start chat');}saveSession(body.data);return body.data;});}
  function loadMessages(){return ensureSession().then(function(session){var query='?sessionId='+encodeURIComponent(session.sessionId);return fetch(apiBase+'/messages'+query,{headers:widgetHeaders(session)}).then(safeJson).then(function(body){if(body.data){state.messages=body.data;render();updateUnread();post('message',{messages:state.messages});}});}).catch(function(error){showError(error.message||'Could not load messages');});}
  function updateIdentity(payload){return ensureSession().then(function(session){var visitor=state.visitor||readVisitor();var body={action:payload.action,sessionId:session.sessionId,anonymousId:visitor.anonymousId,visitor:payload.visitor,attributes:payload.attributes,token:payload.token};return fetch(apiBase+'/identity',{method:'POST',headers:widgetHeaders(session),body:JSON.stringify(body)}).then(safeJson).then(function(response){if(!response.data){throw new Error(response.error||'Could not update identity');}if(response.data.session){saveSession(response.data.session);}if(response.data.messages){state.messages=response.data.messages;render();}post('identity',response.data);return response.data;});}).catch(function(error){showError(error.message||'Could not update identity');});}
  function sendMessage(text){sendEl.disabled=true;clearError();return ensureSession().then(function(session){return fetch(apiBase+'/messages',{method:'POST',headers:widgetHeaders(session),body:JSON.stringify({sessionId:session.sessionId,text:text,clientMessageId:'widget-'+Date.now()+'-'+Math.random().toString(16).slice(2)})}).then(safeJson);}).then(function(body){if(!body.data){throw new Error(body.error||'Could not send message');}state.messages=state.messages.concat([body.data]);render();post('message',{message:body.data});textEl.value='';}).catch(function(error){showError(error.message||'Could not send message');}).finally(function(){sendEl.disabled=false;textEl.focus();});}
  form.addEventListener('submit',function(event){event.preventDefault();var text=textEl.value.trim();if(text){sendMessage(text);}});
  textEl.addEventListener('keydown',function(event){if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();var text=textEl.value.trim();if(text){sendMessage(text);}}});
  window.addEventListener('message',function(event){if(embedOrigin&&event.origin!==embedOrigin){return;}if(!event.data||event.data.source!=='switchbord-widget'){return;}if(event.data.type==='open'){state.open=true;markAllRead();schedulePoll();loadMessages();}if(event.data.type==='close'){state.open=false;schedulePoll();}if(event.data.type==='read'){markAllRead();}if(event.data.type==='send'&&event.data.payload&&event.data.payload.text){sendMessage(String(event.data.payload.text));}if(event.data.type==='identity'&&event.data.payload){if(event.data.payload.visitor){saveVisitor(Object.assign(readVisitor(),event.data.payload.visitor));}updateIdentity(event.data.payload);}});
  var pollTimer=null;
  function schedulePoll(){if(pollTimer){clearTimeout(pollTimer);pollTimer=null;}if(document.visibilityState==='hidden'){return;}pollTimer=setTimeout(function(){pollTimer=null;loadMessages().finally(schedulePoll);},state.open?3000:10000);}
  document.addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden'){if(pollTimer){clearTimeout(pollTimer);pollTimer=null;}}else{loadMessages();schedulePoll();}});
  post('ready',{slug:slug,channelId:channelId});
  loadMessages();
  schedulePoll();
})();
</script>
</body>
</html>`;
};

export const GET = async (
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) => {
	const { slug } = await params;
	const loaded = await loadEmbeddableWidget(request, slug);
	if (!loaded.ok) return loaded.response;
	const display = getWidgetDisplay(loaded.widget);
	const url = new URL(request.url);
	const embedded = url.searchParams.get("embed") === "1";
	const embedOrigin = getWidgetRequestOrigin(request);
	return widgetHtmlResponse(
		renderFrameHtml({
			slug,
			channelId: loaded.widget.id,
			title: display.title,
			welcomeMessage: display.welcomeMessage,
			accent: display.accent,
			embedded,
			embedOrigin,
			directChat: !embedded,
		}),
		undefined,
		{ directChat: !embedded },
	);
};
