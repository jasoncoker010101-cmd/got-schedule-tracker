(() => {
  const addAppSkin = () => {
    if (!document.querySelector('link[data-got-app-skin]')) {
      const skin=document.createElement("link");skin.rel="stylesheet";skin.href="/app-mode.css";skin.dataset.gotAppSkin="1";document.head.appendChild(skin);
    }
    if (!window.matchMedia("(display-mode: standalone)").matches && !window.matchMedia("(display-mode: fullscreen)").matches) return;
    if (document.getElementById("got-app-tabbar")) return;
    const tabs=[["⌂","Home","/"],["◈","Anime","/anime.html"],["▶","Player","/my-patreon.html"],["☆","Profile","/profile.html"],["☷","More","/player-directory.html"]];
    const bar=document.createElement("nav");bar.id="got-app-tabbar";bar.setAttribute("aria-label","App navigation");
    const current=(location.pathname.split("/").pop()||"index.html").toLowerCase();
    for(const [glyph,label,href] of tabs){
      const a=document.createElement("a");a.href=href;
      const target=href==="/"?"index.html":href.slice(1);
      if(current===target || (label==="More"&&["player-directory.html","notifications.html","help.html"].includes(current)))a.setAttribute("aria-current","page");
      const icon=document.createElement("span");icon.className="got-tab-icon";icon.textContent=glyph;
      const caption=document.createElement("span");caption.textContent=label;
      a.append(icon,caption);bar.append(a);
    }
    document.body.appendChild(bar);
  };
  if ("serviceWorker" in navigator) window.addEventListener("load",()=>navigator.serviceWorker.register("/sw.js").catch(()=>{}));
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",addAppSkin);else addAppSkin();
  let installEvent=null;
  const key="gotAppInstallDismissed";
  window.addEventListener("beforeinstallprompt",event=>{
    event.preventDefault();installEvent=event;
    if(localStorage.getItem(key)==="1")return;
    const bar=document.createElement("aside");bar.id="got-install-app";
    bar.innerHTML='<span><strong>Get the G.O.T. app</strong><small>Install it on your home screen.</small></span><button type="button">Install</button><button type="button" aria-label="Dismiss">×</button>';
    Object.assign(bar.style,{position:"fixed",zIndex:"99999",left:"12px",right:"12px",bottom:"max(12px,env(safe-area-inset-bottom))",display:"flex",alignItems:"center",justifyContent:"space-between",gap:"12px",padding:"12px 14px",border:"1px solid #efbd32",borderRadius:"14px",background:"#111923",color:"#fff",boxShadow:"0 8px 30px #0008",font:"14px system-ui"});
    const small=bar.querySelector("small");Object.assign(small.style,{display:"block",color:"#b8c2cc",fontSize:"12px",marginTop:"2px"});
    const buttons=bar.querySelectorAll("button");buttons.forEach((b,i)=>Object.assign(b.style,{border:i===0?"0":"1px solid #536170",borderRadius:"9px",padding:"9px 12px",fontWeight:"800",background:i===0?"#efbd32":"transparent",color:i===0?"#17130a":"#fff"}));
    buttons[0].addEventListener("click",async()=>{if(!installEvent)return;installEvent.prompt();await installEvent.userChoice;installEvent=null;bar.remove()});
    buttons[1].addEventListener("click",()=>{localStorage.setItem(key,"1");bar.remove()});
    document.body.appendChild(bar);
  });
})();
