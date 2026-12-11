(() => {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  let installEvent = null;
  const key = "gotAppInstallDismissed";
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installEvent = event;
    if (localStorage.getItem(key) === "1") return;
    const bar = document.createElement("aside");
    bar.id = "got-install-app";
    bar.innerHTML = '<span><strong>Get the G.O.T. app</strong><small>Install it on your home screen.</small></span><button type="button">Install</button><button type="button" aria-label="Dismiss">×</button>';
    Object.assign(bar.style,{position:"fixed",zIndex:"99999",left:"12px",right:"12px",bottom:"max(12px,env(safe-area-inset-bottom))",display:"flex",alignItems:"center",justifyContent:"space-between",gap:"12px",padding:"12px 14px",border:"1px solid #efbd32",borderRadius:"14px",background:"#111923",color:"#fff",boxShadow:"0 8px 30px #0008",font:"14px system-ui"});
    const small=bar.querySelector("small"); Object.assign(small.style,{display:"block",color:"#b8c2cc",fontSize:"12px",marginTop:"2px"});
    const buttons=bar.querySelectorAll("button"); buttons.forEach((b,i)=>Object.assign(b.style,{border: i===0?"0":"1px solid #536170",borderRadius:"9px",padding:"9px 12px",fontWeight:"800",background:i===0?"#efbd32":"transparent",color:i===0?"#17130a":"#fff"}));
    buttons[0].addEventListener("click",async()=>{if(!installEvent)return;installEvent.prompt();await installEvent.userChoice;installEvent=null;bar.remove();});
    buttons[1].addEventListener("click",()=>{localStorage.setItem(key,"1");bar.remove();});
    document.body.appendChild(bar);
  });
})();
