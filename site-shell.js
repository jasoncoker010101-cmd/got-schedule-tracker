(() => {
"use strict";
const page=(location.pathname.split("/").pop()||"index.html").toLowerCase();
const items=[["Schedule","index.html"],["Profile","profile.html"],["Fanbase","player-directory.html"],["Nexus","nexus.html"],["Anime","anime.html"],["Alerts","notifications.html"],["Help","help.html"]];
items.push(["Admin","admin.html"]);
if(page==="admin.html"||page==="site-doctor.html"){items.push(["Site Doctor","site-doctor.html"]);}
const header=document.createElement("header");header.className="got-site-shell";header.setAttribute("role","banner");
const brand=document.createElement("a");brand.className="got-shell-brand";brand.href="index.html";brand.setAttribute("aria-label","G.O.T Games home");
const logo=document.createElement("img");logo.src="favicon.png";logo.alt="";logo.width=38;logo.height=38;
const word=document.createElement("span");word.append("G.O.T ");const games=document.createElement("b");games.textContent="Games";word.append(games);brand.append(logo,word);
const nav=document.createElement("nav");nav.className="got-shell-nav";nav.setAttribute("aria-label","Main navigation");
const links=document.createElement("div");links.className="got-shell-links";
for(const [label,href] of items){const a=document.createElement("a");a.href=href;a.textContent=label;if(page===href){a.classList.add("active");a.setAttribute("aria-current","page");}links.append(a);}
const tools=document.createElement("div");tools.className="got-shell-tools";tools.setAttribute("aria-label","Account tools");
const oldNav=document.querySelector("nav.main-nav");
if(oldNav){const account=oldNav.querySelector(".account-area");if(account)tools.append(account);}
if(tools.childElementCount)nav.append(links,tools);else nav.append(links);
header.append(brand,nav);document.body.insertBefore(header,document.body.firstChild);
document.querySelectorAll(".topbar, .site-header, .site-nav, nav.main-nav, header.topbar, header.site-header").forEach(node=>node.remove());
document.body.classList.add("got-shell-ready");
})();