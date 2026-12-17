/**
 * One self-contained HTML file: an instant filter over index entries with page
 * jump links, and every page's text below as anchors (#p12). No network, no
 * external files; deterministic output.
 */
import type { IndexModel } from './model';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** JSON safe inside a <script> element. */
function jsonForScript(v: unknown): string {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function renderIndexViewer(model: IndexModel): string {
  const pdf = model.pdfName ? encodeURI(model.pdfName) : undefined;
  const pageSections = model.pages.map(p => {
    const label = p.printed ? `Page ${p.page} (printed ${esc(p.printed)})` : `Page ${p.page}`;
    const open = pdf ? ` <a class="pdf" href="${pdf}#page=${p.page}">open in PDF</a>` : '';
    return `<section id="p${p.page}" class="page"><h3>${label}${open}</h3><pre>${esc(p.text)}</pre></section>`;
  }).join('\n');
  const data = {
    pageCount: model.pageCount,
    pdf: pdf ?? null,
    pages: model.pages.map(p => p.page),
    entries: model.entries.map(e => [e.text, e.page, e.kind === 'heading' ? 'h' : e.kind === 'term' ? 't' : 'l', e.level ?? 0, (e.refs ?? []).map(r => [r.label, r.page])]),
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(model.title)} - index</title>
<link rel="icon" href="data:,">
<style>
:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#1d1d1b;--mut:#6b6a63;--line:#dcd8cc;--acc:#8a3b12;--hi:#ffe9a8}
@media (prefers-color-scheme:dark){:root{--bg:#171715;--fg:#ecebe5;--mut:#9a988f;--line:#34332e;--acc:#f0a070;--hi:#5a4a12}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 Georgia,serif}
header{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);padding:12px 16px;z-index:2}
h1{font-size:1.1rem;margin:0 0 8px}input{width:100%;font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit}
#count{color:var(--mut);font-size:.85rem;margin-top:6px}
main{max-width:860px;margin:0 auto;padding:8px 16px 64px}
ol{list-style:none;padding:0;margin:0}li{display:flex;gap:12px;padding:6px 0;border-bottom:1px solid var(--line);align-items:baseline}
li.h{font-weight:700}li.h2{padding-left:16px}li.h3{padding-left:32px}
a.pg{flex:none;min-width:4.2em;text-align:center;font:600 .8rem system-ui,sans-serif;color:var(--acc);border:1px solid var(--line);border-radius:6px;padding:2px 6px;text-decoration:none}
a.pg:hover,a.ref:hover{background:var(--hi)}.t{flex:1}.refs{color:var(--mut)}a.ref{color:var(--acc);text-decoration:none}
mark{background:var(--hi);color:inherit}.empty{color:var(--mut);padding:16px 0}
h2{font-size:1rem;margin:32px 0 4px;color:var(--mut)}
section.page{padding:8px 0;border-top:1px solid var(--line)}section.page:target{background:var(--hi)}
section.page h3{font:600 .9rem system-ui,sans-serif;margin:4px 0}pre{white-space:pre-wrap;margin:0;font:inherit}a.pdf{font:.8rem system-ui,sans-serif;margin-left:8px;color:var(--acc)}
</style>
</head>
<body>
<header>
<h1>${esc(model.title)}</h1>
<input id="q" type="search" placeholder="Filter: type any words" autocomplete="off" aria-label="Filter entries">
<div id="count" aria-live="polite"></div>
</header>
<main>
<ol id="results"></ol>
<h2>Pages</h2>
${pageSections}
</main>
<script type="application/json" id="data">${jsonForScript(data)}</script>
<script>
(function(){
"use strict";
var data=JSON.parse(document.getElementById("data").textContent);
var entries=data.entries,pageSet={};
data.pages.forEach(function(p){pageSet[p]=true;});
var q=document.getElementById("q"),out=document.getElementById("results"),count=document.getElementById("count");
var LIMIT=400,lower=entries.map(function(e){return e[0].toLowerCase();});
function esc(s){return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}
function hi(text,words){
  var s=esc(text);
  words.forEach(function(w){if(!w)return;var re=new RegExp("("+w.replace(/[\\\\^$.*+?()[\\]{}|]/g,"\\\\$&")+")","ig");s=s.replace(re,"<mark>$1</mark>");});
  return s;
}
function render(){
  var words=q.value.toLowerCase().split(/\\s+/).filter(Boolean),shown=0,total=0,html=[];
  for(var i=0;i<entries.length;i++){
    var ok=true;
    for(var w=0;w<words.length;w++){if(lower[i].indexOf(words[w])<0){ok=false;break;}}
    if(!ok)continue;
    total++;
    if(shown>=LIMIT)continue;
    shown++;
    var e=entries[i],cls=e[2]==="h"?"h"+(e[3]>1?" h"+e[3]:""):"";
    var refs="";
    if(e[4]&&e[4].length){refs=' <span class="refs">'+e[4].map(function(r){
      return r[1]&&pageSet[r[1]]?'<a class="ref" href="#p'+r[1]+'">'+esc(r[0])+"</a>":esc(r[0]);}).join(", ")+"</span>";}
    html.push('<li class="'+cls+'"><a class="pg" href="#p'+e[1]+'">p. '+e[1]+'</a><span class="t">'+hi(e[0],words)+refs+"</span></li>");
  }
  out.innerHTML=html.length?html.join(""):'<li class="empty">No entries match.</li>';
  count.textContent=total+" of "+entries.length+" entries"+(total>shown?" (showing first "+shown+")":"");
}
q.addEventListener("input",render);
render();
})();
</script>
</body>
</html>
`;
}
