import {
	escapeScriptString,
	getWidgetDisplay,
	loadEmbeddableWidget,
	resolveWidgetBaseUrl,
	widgetScriptResponse,
} from "../shared";

export const GET = async (
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) => {
	const { slug } = await params;
	const loaded = await loadEmbeddableWidget(request, slug);
	if (!loaded.ok) return loaded.response;

	const baseUrl = resolveWidgetBaseUrl(request);
	const frameUrl = `${baseUrl}/widgets/${encodeURIComponent(slug)}/frame?embed=1`;
	const iframeId = `switchbord-widget-iframe-${slug}`;
	const launcherId = `switchbord-widget-launcher-${slug}`;
	const namespace = "SwitchbordWidget";
	const display = getWidgetDisplay(loaded.widget);

	const script = `(function(){
  var frameUrl=${escapeScriptString(frameUrl)};
  var iframeId=${escapeScriptString(iframeId)};
  var launcherId=${escapeScriptString(launcherId)};
  var badgeId=launcherId+'-badge';
  var namespace=${escapeScriptString(namespace)};
  var accent=${escapeScriptString(display.accent)};
  var position=${escapeScriptString(display.position)};
  var ready=false;
  var hidden=false;
  var openState=false;
  var listeners={ready:[],open:[],close:[],message:[],error:[],identity:[],unread:[]};
  var queued=Array.isArray(window[namespace]&&window[namespace].q)?window[namespace].q.slice():[];
  function emit(name,payload){(listeners[name]||[]).forEach(function(fn){try{fn(payload);}catch(_){}});}
  function send(type,payload){var frame=document.getElementById(iframeId);if(frame&&frame.contentWindow){frame.contentWindow.postMessage({source:'switchbord-widget',type:type,payload:payload||{}},new URL(frameUrl).origin);}}
  function setVisible(next){hidden=!next;var frame=document.getElementById(iframeId);var launcher=document.getElementById(launcherId);if(frame){frame.style.display=next?'block':'none';}if(launcher){launcher.style.display=next?'flex':'none';}}
  function setBadge(count){var launcher=document.getElementById(launcherId);if(!launcher){return;}var badge=document.getElementById(badgeId);if(!count||count<1){if(badge){badge.remove();}return;}if(!badge){badge=document.createElement('span');badge.id=badgeId;badge.setAttribute('aria-hidden','true');badge.style.cssText='position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#ef4444;color:white;font:600 11px/18px system-ui,-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;text-align:center;pointer-events:none;box-shadow:0 2px 6px rgba(15,23,42,.25);';launcher.appendChild(badge);}badge.textContent=count>99?'99+':String(count);}
  function open(){openState=true;var frame=document.getElementById(iframeId);if(frame){frame.style.width='380px';frame.style.height='640px';frame.style.opacity='1';}setBadge(0);send('open');send('read');emit('open');}
  function close(){openState=false;var frame=document.getElementById(iframeId);if(frame){frame.style.width='0';frame.style.height='0';frame.style.opacity='0';}send('close');emit('close');}
  function toggle(){openState?close():open();}
  function ensure(){if(document.getElementById(iframeId)){return;}
    var frame=document.createElement('iframe');
    frame.id=iframeId;
    frame.title='Switchbord website chat';
    frame.src=frameUrl;
    frame.allow='clipboard-write';
    frame.style.cssText='position:fixed;'+position+':20px;bottom:92px;width:0;height:0;border:0;border-radius:18px;box-shadow:0 24px 80px rgba(15,23,42,.22);z-index:2147483647;opacity:0;transition:width .18s ease,height .18s ease,opacity .18s ease;background:transparent;color-scheme:light;';
    var launcher=document.createElement('button');
    launcher.id=launcherId;
    launcher.type='button';
    launcher.setAttribute('aria-label','Open chat');
    launcher.className='switchbord-widget-launcher';
    launcher.style.cssText='position:fixed;'+position+':20px;bottom:20px;width:58px;height:58px;border:0;border-radius:999px;background:'+accent+';color:white;box-shadow:0 14px 40px rgba(5,150,105,.35);z-index:2147483647;display:flex;align-items:center;justify-content:center;cursor:pointer;font:600 24px/1 system-ui,-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;';
    launcher.textContent='?';
    launcher.addEventListener('click',toggle);
    document.body.appendChild(frame);
    document.body.appendChild(launcher);
  }
  var api={open:open,close:close,toggle:toggle,show:function(){setVisible(true);},hide:function(){setVisible(false);},on:function(name,fn){if(listeners[name]&&typeof fn==='function'){listeners[name].push(fn);}return api;},send:function(text){send('send',{text:text});return api;},setVisitor:function(visitor){send('identity',{action:'setVisitor',visitor:visitor||{}});return api;},setAttributes:function(attributes){send('identity',{action:'setAttributes',attributes:attributes||{}});return api;},login:function(token,attributes){send('identity',{action:'login',token:token,attributes:attributes||{}});return api;},logout:function(){send('identity',{action:'logout'});return api;},q:[]};
  window[namespace]=api;
  window.addEventListener('message',function(event){if(event.origin!==new URL(frameUrl).origin||!event.data||event.data.source!=='switchbord-widget-frame'){return;}if(event.data.type==='ready'){ready=true;emit('ready',event.data.payload||{});}if(event.data.type==='message'){emit('message',event.data.payload||{});}if(event.data.type==='identity'){emit('identity',event.data.payload||{});}if(event.data.type==='error'){emit('error',event.data.payload||{});}if(event.data.type==='unread'){var payload=event.data.payload||{};var count=typeof payload.count==='number'&&payload.count>0?Math.floor(payload.count):0;if(openState){count=0;}setBadge(count);emit('unread',{count:count});}});
  function boot(){ensure();queued.forEach(function(call){var fn=api[call[0]];if(typeof fn==='function'){fn.apply(api,call.slice(1));}});}
  if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',boot,{once:true});}else{boot();}
})();`;

	return widgetScriptResponse(script);
};
