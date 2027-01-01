
/* =========================
   CONFIGURATION SUPABASE
   ========================= */
const SUPABASE_URL="https://hbfbocrodyfydvikxbql.supabase.co";
const SUPABASE_KEY="sb_publishable_a8FQDW_M5Lxamtfn5mNogA_Fcyro_0L";
let busafRealtime=null;
let busafRealtimeInitPromise=null;
let busafDataRealtimeChannel=null;
let busafRealtimeRefreshTimer=null;
let busafEventsSyncPromise=null;
let busafVideoChannel=null;
let busafVideoStream=null;
const busafVideoPeers=new Map();
const busafVideoId=(globalThis.crypto&&crypto.randomUUID)?crypto.randomUUID():('u-'+Date.now()+'-'+Math.random().toString(36).slice(2));
async function initBusafRealtime(){
 if(busafRealtime && typeof busafRealtime.channel === "function") return busafRealtime;
 if(busafRealtimeInitPromise)return busafRealtimeInitPromise;
 busafRealtimeInitPromise=(async()=>{
 if(!window.supabase?.createClient){
  const cdns=[
   "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2",
   "https://unpkg.com/@supabase/supabase-js@2"
  ];
  for(const url of cdns){
   if(window.supabase?.createClient) break;
   try{
    await new Promise((resolve,reject)=>{
     const script=document.createElement("script");
     script.src=url; script.async=true;
     const timer=setTimeout(()=>{script.removeEventListener("load",loaded);script.removeEventListener("error",failed);reject(new Error("Délai dépassé pendant le chargement de Supabase Realtime."));},10000);
     function loaded(){clearTimeout(timer);resolve();}
     function failed(){clearTimeout(timer);reject(new Error("Source Supabase indisponible."));}
     script.addEventListener("load",loaded,{once:true});
     script.addEventListener("error",failed,{once:true});
     document.head.appendChild(script);
    });
   }catch(e){console.warn("Chargement Realtime via "+url+" impossible",e);}
  }
 }
 if(!window.supabase?.createClient) throw new Error("La bibliothèque Supabase Realtime ne s’est pas chargée. Vérifie la connexion Internet ou le blocage des services externes.");
 busafRealtime=window.supabase.createClient(SUPABASE_URL,SUPABASE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 if(!busafRealtime || typeof busafRealtime.channel!=="function") { busafRealtime=null; throw new Error("Supabase Realtime est chargé, mais le canal de communication n’est pas disponible."); }
 return busafRealtime;
 })();
 try{return await busafRealtimeInitPromise;}
 finally{busafRealtimeInitPromise=null;}
}
async function startBusafDataRealtime(){
 if(!state.userId||!state.token)return;
 try{
  const realtime=await initBusafRealtime();
  if(!realtime?.channel||!realtime.realtime?.setAuth)throw new Error("Realtime authentifié indisponible.");
  realtime.realtime.setAuth(state.token);
  if(busafDataRealtimeChannel)return busafDataRealtimeChannel;
  const channel=realtime.channel("busaf-account-live-"+String(state.userId));
  const tables=["ventes","busaf_reventes","busaf_depot_vente","busaf_commissions","busaf_events","busaf_meetings"];
  for(const table of tables){
   channel.on("postgres_changes",{event:"*",schema:"public",table},()=>{
    if(!state.userId||!state.token)return;
    if(busafRealtimeRefreshTimer)clearTimeout(busafRealtimeRefreshTimer);
    busafRealtimeRefreshTimer=setTimeout(async()=>{
     busafRealtimeRefreshTimer=null;
     if(table==="busaf_events"){await syncSharedBusafEvents();return;}
     if(table==="busaf_meetings"){await syncMeetingsFromServer();if(state.screen==="meetings")render();return;}
     window.__busafHomeMetricsCache=null;
     window.__busafWalletBalanceCache=null;
     const screen=state.screen;
     if(["member","partner","money"].includes(screen)){
      await Promise.allSettled([loadMemberHomeMetrics(),loadMemberWalletBalance(),loadMemberSalesProgress()]);
     }else if(screen==="commissions"){
      await loadMemberCommissions();if(state.screen===screen)render();
     }else if(screen==="profits"){
      await loadMemberProfits();if(state.screen===screen)render();
     }else if(screen==="stockMarket"){
      await loadMarketDepot();if(state.screen===screen){render();loadMemberResales();}
     }else if(screen==="orders"&&typeof loadMemberOrders==="function"){
      await loadMemberOrders();if(state.screen===screen)render();
     }else if(screen==="founder"||screen.startsWith("founder")){
      if(typeof founderLoadStats==="function")await founderLoadStats();
      if(state.screen===screen)render();
     }
    },350);
   });
  }
  busafDataRealtimeChannel=channel;
  channel.subscribe(status=>{
   if(status==="SUBSCRIBED")console.info("BuSAF : synchronisation instantanée du compte active.");
   else if(status==="CHANNEL_ERROR"||status==="TIMED_OUT")console.warn("BuSAF Realtime indisponible temporairement :",status);
  });
  return channel;
 }catch(e){console.warn("Synchronisation temps réel BuSAF non disponible :",e);return null;}
}
function safeEventText(details){try{return typeof details==='string'?details:JSON.stringify(details||{});}catch(e){return '';}}
async function logSharedBusafEvent(event_type,title,details={}){
 if(!state.userId||!state.token)return;
 try{await api('/rest/v1/busaf_events',{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify({event_type,title,details,user_id:null})});}catch(e){console.warn('Événement BuSAF non enregistré:',e);}
}
async function syncSharedBusafEvents(){
 if(!state.userId||!state.token)return;
 if(busafEventsSyncPromise)return busafEventsSyncPromise;
 busafEventsSyncPromise=(async()=>{
 try{
  const rows=await api('/rest/v1/busaf_events?or=(user_id.is.null,user_id.eq.'+encodeURIComponent(state.userId)+')&select=id,event_type,title,details,created_at&order=created_at.desc&limit=50');
  if(!Array.isArray(rows))return; let changed=false;
  // Les connexions et déconnexions sont des traces techniques, pas des notifications destinées aux utilisateurs.
  const authEventTypes=new Set(['login','logout','connexion','deconnexion','connection','disconnection','user_login','user_logout']);
  const previousCount=state.notifications.length;
  state.notifications=state.notifications.filter(n=>!authEventTypes.has(String(n?.type||'').toLowerCase()));
  if(state.notifications.length!==previousCount)changed=true;
  for(const ev of rows.reverse()){
   const eventType=String(ev?.event_type||'').toLowerCase();
   if(authEventTypes.has(eventType))continue;
   const sid='server-event-'+String(ev.id); if((state.dismissedServerNotifications||[]).includes(sid)||state.notifications.some(n=>n.serverId===sid))continue;
   const d=ev.details||{}; let text=ev.title||'Nouvelle action BuSAF';
   if(ev.event_type==='reunion_creee')text=`${ev.title}${d.date?' — '+d.date:''}${d.time?' à '+d.time:''}`;
   if(ev.event_type==='produit_marche')text=`${ev.title}${d.nom?' : '+d.nom:''}${d.prix?' — '+money(d.prix):''}`;
   state.notifications.push({id:Date.now()+Math.random(),serverId:sid,title:ev.title||'Nouvelle action BuSAF',text,type:ev.event_type,date:new Date(ev.created_at).toLocaleString('fr-FR'),read:false}); changed=true;
  }
  if(changed){state.notifications=state.notifications.slice(-100).reverse();saveState();render();}
 }catch(e){console.warn('Notifications BuSAF non synchronisées:',e);}
 })();
 try{return await busafEventsSyncPromise;}
 finally{busafEventsSyncPromise=null;}
}
async function syncMeetingsFromServer(){
 if(!state.userId||!state.token)return;
 try{
  const rows=await api('/rest/v1/busaf_meetings?select=id,type,date,time,room,status,created_by,created_at&order=date.asc,time.asc');
  if(Array.isArray(rows)){state.meetings=rows.map(x=>({id:x.id,type:x.type,date:x.date,time:String(x.time||'').slice(0,5),room:x.room,status:x.status||'Prévue',createdBy:x.created_by,createdAt:x.created_at}));saveState();}
 }catch(e){console.warn('Réunions BuSAF non synchronisées:',e);}
}


/* =========================
   ÉTAT
   ========================= */
function safeJson(key,fallback){
  try{
    const raw=localStorage.getItem(key);
    if(!raw)return fallback;
    const value=JSON.parse(raw);
    // Les données de ces espaces sont toujours des listes.
    // Si une ancienne version a enregistré une autre forme, on repart proprement.
    if(Array.isArray(fallback) && !Array.isArray(value)){
      localStorage.removeItem(key);
      return fallback;
    }
    return value;
  }catch(e){
    console.warn("BuSAF localStorage invalide:",key,e);
    try{localStorage.removeItem(key)}catch(_){}
    return fallback;
  }
}

const state={
  userId:"",
  email:"",
  token:"",
  profile:null,
  screen:"public",
  historyDepth:0,
  marketSales:Number(localStorage.getItem("busaf_market_sales")||0),
  marketStock:Number(localStorage.getItem("busaf_market_stock")||0),
  marketStockItems:safeJson("busaf_market_stock_items",[]),
  boutiqueStock:Number(localStorage.getItem("busaf_boutique_stock")||0),
  marketBalance:Number(localStorage.getItem("busaf_market_balance")||0),
  boutiqueBalance:Number(localStorage.getItem("busaf_boutique_balance")||0),
  orders:safeJson("busaf_orders",[]),
  invites:safeJson("busaf_invites",[]),
  sales:safeJson("busaf_sales",[]),
  notifications:safeJson("busaf_notifications",[]),
  dismissedServerNotifications:safeJson("busaf_dismissed_notifications",[]),
  meetings:safeJson("busaf_meetings",[]),
  boutiqueProducts:safeJson("busaf_boutique_products",[]),
  boutiqueCatalog:[],boutiqueCatalogLoaded:false,boutiqueCatalogLoading:false,boutiqueCatalogPromise:null,boutiqueCatalogError:"",
  marketCatalog:[],
  favoriteProductIds:[],
  reviewStats:{},
  marketCatalogLoaded:false,
  marketCatalogPromise:null,
  benefitRate:40,
  benefitPromoActive:false,
  benefitPromoExpiresAt:null,
  authSessions:[],authSessionsLoading:false,authSessionsLoaded:false,authSessionsError:"",founderSessions:[],founderSessionsLoading:false,founderSessionsLoaded:false,founderSessionsError:""
};

// Produits de démonstration/test : ils ne doivent jamais apparaître dans BuSAF réel.
// Les produits du Marché sont des produits réels enregistrés dans public.produits.
// Aucun filtrage par nom : un produit appelé « Test photo », par exemple, peut être un vrai produit.
function filterRealProducts(list){
 return Array.isArray(list)?list:[];
}

function currentProducts(){
 return Array.isArray(state.marketCatalog)?state.marketCatalog:[];
}

let busafMarketTier=1;
function busafTierForPrice(price){const n=Number(price||0);return n<=50000?1:(n<=500000?2:3);}
function busafProductPromotion(p,now=Date.now()){
 const original=Number(p?.prix||0),promo=Number(p?.prix_promotionnel||0);
 const start=p?.promotion_debut?new Date(p.promotion_debut).getTime():NaN;
 const end=p?.promotion_fin?new Date(p.promotion_fin).getTime():NaN;
 const active=p?.promotion_active===true&&Number.isFinite(promo)&&promo>0&&promo<original&&Number.isFinite(start)&&Number.isFinite(end)&&start<end&&now>=start&&now<=end;
 return {active,original,price:active?promo:original,start,end,saving:active?original-promo:0};
}
function busafProductPrice(p){return busafProductPromotion(p).price;}
function busafDateInput(value){
 if(!value)return '';
 const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';
 const local=new Date(d.getTime()-d.getTimezoneOffset()*60000);
 return local.toISOString().slice(0,16);
}
function busafTierName(tier){return tier===1?'Accessible':tier===2?'Premium':'Prestige';}
function busafTierRange(tier){return tier===1?'Jusqu’à 50 000 FCFA':tier===2?'50 001 à 500 000 FCFA':'Plus de 500 000 FCFA';}
function setBusafMarketTier(tier){busafMarketTier=Math.max(1,Math.min(3,Number(tier)||1));render();}
function busafMarketTierTabs(){return '<nav class="busaf-market-tabs" aria-label="Choisir un marché numérique">'+[1,2,3].map(t=>'<button type="button" class="'+(busafMarketTier===t?'active':'')+'" onclick="setBusafMarketTier('+t+')"><strong>Marché '+t+'</strong><small>'+busafTierName(t)+'</small></button>').join('')+'</nav>';}
function publicProductView(p){
 const promotion=busafProductPromotion(p);
 const price=promotion.price;
 const rate=Number(state.benefitRate||40);
 const fixedBenefit=p?.benefice_vendeur_fcfa!==null&&p?.benefice_vendeur_fcfa!==undefined&&p?.benefice_vendeur_fcfa!=='';
 const gain=promotion.price*rate/100;
 const tier=busafTierForPrice(price);
 const image=p?.image_url||'';
 const img=image?'<img src="'+esc(image)+'" alt="'+esc(p?.nom||'Produit')+'" onclick="openPhotoLightbox(this.src,this.alt)" loading="lazy">':'<div class="market-v2-placeholder">📦</div>';
 return '<article class="public-product market-v3-card">'+
  '<div class="market-v3-image">'+img+'<span>MARCHÉ '+tier+' • '+busafTierName(tier).toUpperCase()+'</span></div>'+
  '<div class="market-v3-info">'+
   '<div class="market-v3-heading"><h3>'+esc(p?.nom||'Produit BuSAF')+'</h3><div class="market-v3-price"><small>PRIX</small>'+(promotion.active?'<del>'+money(promotion.original)+'</del> ':'')+'<strong>'+money(price)+'</strong></div></div>'+(promotion.active?'<small class="market-v3-promo">PROMOTION INDIVIDUELLE · ÉCONOMISE '+money(promotion.saving)+'</small>':'')+
   '<p class="market-v3-description">'+esc(p?.description||'Découvrez ce produit du Marché BuSAF.')+'</p>'+
   '<div class="market-v3-content">'+marketContentBadges(p?.id)+'</div>'+
   '<div class="market-v3-benefit"><span>Bénéfice vendeur par revente confirmée</span><strong>+ '+money(gain)+'</strong></div>'+
   '<div class="market-v3-bottom"><span class="market-v3-reviews">'+(state.reviewStats?.[String(p?.id)]?('★ '+state.reviewStats[String(p.id)].moyenne+'/5 · '+state.reviewStats[String(p.id)].total+' avis'):'☆ Pas encore noté')+'</span>'+
   '<button data-product-id="'+esc(String(p?.id||''))+'" onclick="viewMarketProduct(this.dataset.productId)">Consulter la fiche <span>→</span></button></div>'+
   (state.userId&&!isFounder()?'<button class="market-v3-favorite" data-favorite-id="'+esc(String(p?.id||''))+'" onclick="toggleFavoriteProduct(this.dataset.favoriteId)">'+((state.favoriteProductIds||[]).includes(String(p?.id))?'♥ Dans mes favoris':'♡ Ajouter aux favoris')+'</button>':'')+
  '</div></article>';
}
function productForId(id){
 return currentProducts().find(x=>String(x.id)===String(id))||null;
}
async function loadFavoriteProducts(){
 if(!state.userId||!state.token){state.favoriteProductIds=[];return [];}
 const rows=await api("/rest/v1/busaf_favoris?select=produit_id&user_id=eq."+encodeURIComponent(state.userId)+"&order=created_at.desc",{timeoutMs:12000});
 state.favoriteProductIds=(Array.isArray(rows)?rows:[]).map(x=>String(x.produit_id));
 return state.favoriteProductIds;
}
async function toggleFavoriteProduct(id){
 if(!state.userId||!state.token){openModal("Connexion requise",'<p>Connecte-toi pour enregistrer tes favoris.</p><button class="btn" onclick="closeModal();setScreen(\'login\')">SE CONNECTER</button>');return;}
 const productId=String(id||"");if(!productId)return;
 const exists=(state.favoriteProductIds||[]).includes(productId);
 try{
  if(exists){
   await api("/rest/v1/busaf_favoris?user_id=eq."+encodeURIComponent(state.userId)+"&produit_id=eq."+encodeURIComponent(productId),{method:"DELETE",headers:{Prefer:"return=minimal"},timeoutMs:12000});
   state.favoriteProductIds=state.favoriteProductIds.filter(x=>x!==productId);
  }else{
   await api("/rest/v1/busaf_favoris",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify({user_id:state.userId,produit_id:productId}),timeoutMs:12000});
   state.favoriteProductIds=[...(state.favoriteProductIds||[]),productId];
  }
  if(state.screen==="favorites")render();
  else{
   const button=[...document.querySelectorAll("[data-favorite-id]")].find(b=>b.dataset.favoriteId===productId);
   if(button){button.textContent=exists?"♡ Ajouter aux favoris":"♥ Enregistré";button.classList.toggle("is-favorite",!exists);}
  }
 }catch(e){openModal("Favoris indisponibles",'<p>'+esc(e.message||"Impossible d’enregistrer ce favori.")+'</p><button class="btn alt" onclick="closeModal()">FERMER</button>');}
}
function memberFavorites(){
 const ids=new Set(state.favoriteProductIds||[]);
 const products=currentProducts().filter(p=>ids.has(String(p.id)));
 return '<section class="member-market-v2"><header class="member-market-v2-head"><small>ESPACE MEMBRE • SÉLECTION PERSONNELLE</small><h1>Mes favoris</h1><p>Retrouve ici les produits numériques que tu souhaites consulter plus tard.</p></header><div class="market-page-v2-toolbar"><div><small>MA SÉLECTION</small><b>'+products.length+' produit(s) enregistré(s)</b></div><button onclick="loadFavoriteProducts().then(()=>render())">↻ Actualiser</button></div><div class="public-v2-products">'+(products.map(publicProductView).join("")||'<div class="empty">Tu n’as pas encore enregistré de produit. Ouvre le Marché et touche « Ajouter aux favoris » sur un produit.</div>')+'</div><button class="btn alt" onclick="setScreen(\'market\')">← RETOUR AU MARCHÉ</button></section>';
}

const publicSpaces=[
 ["market","🛒","Produits du Marché"],
 ["benefits","🎁","Avantages BuSAF"],
 ["profits","💰","Bénéfices possibles"],
 ["commissions","🤝","Commissions possibles"],
 ["rules","📜","Conditions & règlements"]
];

const memberSpaces=[
 ["market","▦","BUSAF MARKET"],["invites","👥","Mes Invités"],["orders","📦","Mes Commandes"],
 ["account","💼","Mon Compte"],["profits","💰","Mes Bénéfices"],["commissions","🤝","Mes Commissions"],["partner","⭐","Progression Partner"],
 ["memberBenefits","🎁","Avantages membres"],["money","💳","Dépôt / Retrait"],["stockMarket","↗","BUSAF RESELLER"],
 ["notifications","🔔","Notifications"],["rules","📜","Règles"],["help","❓","Aide"],
 ["privacy","🔒","Confidentialité"],["contact","📞","Contact"],["how","📖","Fonctionnement"],["logout","🚪","Déconnexion"]
];

function saveState(){
 localStorage.setItem("busaf_market_sales",state.marketSales);
 localStorage.setItem("busaf_market_stock",state.marketStock);
 localStorage.setItem("busaf_boutique_stock",state.boutiqueStock);
 localStorage.setItem("busaf_market_balance",state.marketBalance);
 localStorage.setItem("busaf_boutique_balance",state.boutiqueBalance);
 localStorage.setItem("busaf_orders",JSON.stringify(state.orders));
 localStorage.setItem("busaf_invites",JSON.stringify(state.invites));
 localStorage.setItem("busaf_sales",JSON.stringify(state.sales));
 localStorage.setItem("busaf_notifications",JSON.stringify(state.notifications));
 localStorage.setItem("busaf_dismissed_notifications",JSON.stringify(state.dismissedServerNotifications||[]));
 localStorage.setItem("busaf_meetings",JSON.stringify(state.meetings));
 localStorage.setItem("busaf_boutique_products",JSON.stringify(state.boutiqueProducts));
}
function esc(v){return String(v??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[m]))}
function money(n){return Number(n||0).toLocaleString("fr-FR")+" FCFA"}

/* ===== NAVIGATION BuSAF : historique réel du bouton Retour Android ===== */
function normalScreen(screen){
 const fallback=state.userId?(isFounder()?"founder":"member"):"public";
 const allowed=["public","market","boutiques","myBoutique","benefits","profits","commissions","rules","signup","login","member","invites","orders","account","partner","memberBenefits","money","stockMarket","favorites","notifications","help","privacy","contact","how","founder","founderMarket","founderDashboard","founderStats","founderFinance","founderWallet","founderPayments","founderMembers","founderDirectInvites","founderReferral","founderStocks","founderAnnouncements","founderSettings","founderSessions","settings","founderSupport","memberSupportRequests","myBoutique","myContents","myLibrary","busafAcademy","trainingCenter","certificates","bonus100"];
 return allowed.includes(String(screen||""))?String(screen):fallback;
}

function loadMemberScreenData(screen){
 // Charger les données au moment où la rubrique devient visible.
 // Les fonctions existantes conservent leurs contrôles de session, cache et RLS.
 if(!state.userId||!state.token)return;
 if(isFounder()){
  if(screen==="founder"&&typeof founderLoadStats==="function"){
   Promise.resolve(founderLoadStats()).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Tableau de bord fondateur:",e));
  }else if(screen==="founderDirectInvites"&&typeof loadDirectInvites==="function"){
   Promise.resolve(loadDirectInvites()).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Invités fondateur:",e));
  }else if(screen==="founderStocks"&&typeof loadFounderStocks==="function"){
   Promise.resolve(loadFounderStocks()).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Stocks fondateur:",e));
  }else if(screen==="founderMembers"&&typeof refreshFounderMembers==="function"){
   Promise.resolve(refreshFounderMembers()).catch(e=>console.warn("Membres fondateur:",e));
  }else if(screen==="founderWallet"&&typeof loadFounderWallet==="function"){
   Promise.resolve(loadFounderWallet()).catch(e=>console.warn("Portefeuille fondateur:",e));
  }else if((screen==="myContents"||screen==="myLibrary")&&typeof loadMyProductContents==="function"){
   Promise.resolve(screen==="myContents"?loadMyProductContents(true):loadMyLibrary(true)).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Contenus BuSAF:",e));
  }else if(screen==="founderFinance"&&typeof founderLoadStats==="function"){
   Promise.resolve(founderLoadStats()).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Finances fondateur:",e));
  }
  return;
 }
 if(!state.profile?.id)return;
 if(screen==="orders"&&typeof loadMemberOrders==="function"){
  Promise.resolve(loadMemberOrders()).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Commandes BuSAF:",e));
 }else if(screen==="profits"&&typeof loadMemberProfits==="function"){
  Promise.resolve(loadMemberProfits()).catch(e=>console.warn("Bénéfices BuSAF:",e));
 }else if(screen==="commissions"&&typeof loadMemberCommissions==="function"){
  Promise.resolve(loadMemberCommissions()).catch(e=>console.warn("Commissions BuSAF:",e));
 }else if(screen==="money"){
  Promise.allSettled([
   typeof loadMemberWalletBalance==="function"?loadMemberWalletBalance():null,
   typeof loadMemberDepositHistory==="function"?loadMemberDepositHistory():null,
   typeof loadMemberWithdrawalHistory==="function"?loadMemberWithdrawalHistory():null
  ]);
 }else if(screen==="invites"&&typeof loadDirectInvites==="function"){
  Promise.resolve(loadDirectInvites()).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Invités BuSAF:",e));
 }else if((screen==="partner"||screen==="bonus100"||screen==="memberBenefits")&&typeof loadMemberSalesProgress==="function"){
  Promise.resolve(loadMemberSalesProgress()).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Progression commerciale BuSAF:",e));
 }else if(screen==="memberSupportRequests"&&typeof refreshMemberSupport==="function"){
  refreshMemberSupport().catch(e=>console.warn("Support membre:",e));
 }else if((screen==="trainingCenter"||screen==="busafAcademy")&&typeof loadBusafFormationProgress==="function"){
  Promise.resolve(loadBusafFormationProgress(true)).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Formation BuSAF:",e));
 }else if(screen==="certificates"&&typeof loadMemberCertificates==="function"){
  Promise.resolve(loadMemberCertificates(true)).catch(e=>console.warn("Attestations BuSAF:",e));
 }else if(screen==="myContents"||screen==="myLibrary"){
  Promise.resolve(screen==="myContents"?loadMyProductContents(true):loadMyLibrary(true)).then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Contenus BuSAF:",e));
 }
}

function setScreen(screen){
 screen=normalScreen(screen);
 if(screen==="favorites"&&state.userId&&!isFounder())loadMarketCatalog().then(()=>loadFavoriteProducts()).then(()=>{if(state.screen==="favorites")render();}).catch(e=>console.warn("Favoris:",e));
 if(screen==="notifications"){
  state.notifications.forEach(n=>{if(n)n.read=true;});
  saveState();
 }
 if(screen===state.screen){
  loadMemberScreenData(screen);
  if(screen==="member"&&state.userId)loadMemberSalesProgress();
  if(screen==="member"&&state.userId)loadMemberHomeMetrics();
  if(screen==="notifications")render();
  if(screen==="founderPayments" && isFounder() && !state.founderPaymentsLoading)refreshFounderPayments();
 
  if(screen==="stockMarket" && state.userId)loadMarketDepot().then(()=>{if(state.screen===screen){render();loadMemberResales();}});
  return;
 }
 state.screen=screen;
 state.historyDepth=(state.historyDepth||0)+1;
 history.pushState({busafScreen:screen,busafDepth:state.historyDepth},"","#"+screen);
 render();
 loadMemberScreenData(screen);
 // Si l’utilisateur ouvre une rubrique pendant la restauration de son profil,
 // compléter le profil en arrière-plan puis rafraîchir uniquement l’écran encore actif.
 if(state.userId && state.token && !state.profile?.id){
  loadProfile().then(()=>{
   if(state.screen===screen){
    render();
    loadActiveWorkspaceData().catch(e=>console.warn("Espace BuSAF après navigation :",e));
    loadMemberScreenData(screen);
   }
  }).catch(e=>console.warn("Profil en attente pendant la navigation BuSAF :",e.message||e));
 }
 if(screen==="member" && state.userId && !isFounder())loadMemberHomeMetrics();
 if(screen==="founderPayments" && isFounder())refreshFounderPayments();
 if(screen==="founderSupport" && isFounder())refreshFounderSupport();
 if(screen==="stockMarket" && state.userId)loadMarketDepot().then(()=>{if(state.screen===screen){render();loadMemberResales();}});
 if(screen==="market" || screen==="public" || screen==="products" || screen==="founderMarket" || screen==="founderStocks"){
  // Le résumé des avis est chargé uniquement quand une rubrique qui les affiche est ouverte.
  if(screen==="market"||screen==="public")loadReviewStats().catch(()=>{});
  // Toujours actualiser les données du Marché en arrière-plan à l'ouverture.
  loadMarketCatalog().then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Actualisation automatique du Marché:",e));
 }
 if(screen==="favorites")loadReviewStats().catch(()=>{});
 window.scrollTo({top:0,left:0,behavior:"instant"});
}

function goBack(){
 /* Le bouton Retour de BuSAF utilise exactement le même historique que le
    bouton Retour physique/Android. On ne recrée jamais une nouvelle entrée. */
 if((state.historyDepth||0)>0){
   history.back();
   return;
 }
 const fallback=state.userId?(isFounder()?"founder":"member"):"public";
 state.screen=fallback;
 state.historyDepth=0;
 history.replaceState({busafScreen:fallback,busafDepth:0},"","#"+fallback);
 render();
 window.scrollTo({top:0,left:0,behavior:"instant"});
}

window.addEventListener("popstate",(event)=>{
 // Priorité absolue à la visionneuse : le premier Retour ferme le zoom
 // sans déclencher la navigation entre les écrans BuSAF.
 const photoBox=document.getElementById("photoLightbox");
 if(photoBox&&photoBox.classList.contains("open")){
  busafPhotoHistoryEntry=false;
  window.closePhotoLightbox(true);
  return;
 }
 const fromHistory=event.state?.busafScreen;
 const fromHash=location.hash.replace(/^#/,"");
 const screen=normalScreen(fromHistory||fromHash);
 state.historyDepth=Math.max(0,Number(event.state?.busafDepth)||0);
 state.screen=screen;
 render();
 if(state.userId && state.token && !state.profile?.id){
  loadProfile().then(()=>{
   if(state.screen===screen){render();loadActiveWorkspaceData().catch(e=>console.warn("Espace BuSAF après retour navigation :",e));}
  }).catch(e=>console.warn("Profil en attente après retour navigation :",e.message||e));
 }
 if(screen==="market" || screen==="public" || screen==="products" || screen==="founderMarket" || screen==="founderStocks"){
  loadMarketCatalog().then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Actualisation automatique du Marché:",e));
 }
 window.scrollTo({top:0,left:0,behavior:"instant"});
});
function openModal(title,html){
 document.getElementById("modalbox").innerHTML=
 `<div class="modalhead"><h2 style="color:var(--green);margin:0">${title}</h2><button class="close" onclick="closeModal()">✕</button></div>${html}`;
 document.getElementById("modal").classList.add("open");
}
function closeModal(){document.getElementById("modal").classList.remove("open")}

async function api(path,options={}){
 // Les lectures GET peuvent être retentées une fois après une erreur réseau/serveur
 // transitoire. Les POST/PUT/PATCH/DELETE ne sont jamais rejoués automatiquement
 // pour éviter tout doublon de vente, paiement, commission ou opération métier.
 const method=String(options.method||"GET").toUpperCase();
 const safeRead=method==="GET"||method==="HEAD";
 const maxAttempts=safeRead?2:1;
 const headers=Object.assign({"apikey":SUPABASE_KEY},options.headers||{});
 if(options.body!==undefined && options.body!==null && !Object.keys(headers).some(k=>k.toLowerCase()==="content-type"))headers["Content-Type"]="application/json";
 if(state.token&&!Object.keys(headers).some(k=>k.toLowerCase()==="authorization"))headers.Authorization="Bearer "+state.token;
 const timeoutMs=Number.isFinite(options.timeoutMs)?Math.max(1000,options.timeoutMs):20000;
 const externalSignal=options.signal;
 let r=null,text="",lastError=null;
 for(let attempt=0;attempt<maxAttempts;attempt++){
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),timeoutMs);
  const abortFromCaller=()=>controller.abort();
  if(externalSignal){
   if(externalSignal.aborted)controller.abort();
   else externalSignal.addEventListener("abort",abortFromCaller,{once:true});
  }
  try{
   const requestOptions=Object.assign({},options,{method,headers,signal:controller.signal});
   delete requestOptions.timeoutMs;
   delete requestOptions.signal;
   requestOptions.signal=controller.signal;
   r=await fetch(SUPABASE_URL+path,requestOptions);
   text=await r.text();
   if(r.status>=500 && attempt+1<maxAttempts){
    await new Promise(resolve=>setTimeout(resolve,400));
    continue;
   }
   lastError=null;
   break;
  }catch(e){
   lastError=e;
   if(attempt+1<maxAttempts && !(e&&e.name==="AbortError") && !(externalSignal&&externalSignal.aborted)){
    await new Promise(resolve=>setTimeout(resolve,400));
    continue;
   }
   if(e&&e.name==="AbortError")throw new Error("Supabase n’a pas répondu dans le délai de "+Math.round(timeoutMs/1000)+" s. Réessaie une fois; si cela continue, le service Auth ou la connexion au serveur doit être diagnostiqué.");
   throw new Error("Connexion au serveur impossible. Vérifie Internet puis réessaie.");
  }finally{
   clearTimeout(timeout);
   if(externalSignal)externalSignal.removeEventListener("abort",abortFromCaller);
  }
 }
 if(lastError)throw lastError;
 let data={};
 try{data=text?JSON.parse(text):{}}catch{data={raw:text}}
 if(!r?.ok)throw new Error(data.msg||data.message||data.error_description||data.raw||"Erreur Supabase");
 return data;
}
let busafProfileLoadPromise=null;
function loadProfile(){
 if(!state.userId||!state.token){state.profile=null;return Promise.resolve(null);}
 // Mutualiser la lecture du profil pendant le démarrage : plusieurs rubriques
 // peuvent demander le même profil au même moment sur mobile.
 if(busafProfileLoadPromise)return busafProfileLoadPromise;
 const requestedUserId=String(state.userId);
 const task=loadProfileCore(requestedUserId);
 busafProfileLoadPromise=task;
 return task.finally(()=>{
  if(busafProfileLoadPromise===task)busafProfileLoadPromise=null;
 });
}
async function loadProfileCore(requestedUserId){
 if(!state.userId||!state.token||String(state.userId)!==requestedUserId)return null;
 // Lecture directe du profil sous RLS : évite un RPC non nécessaire au retour de connexion.
 // Le filtre UID empêche de charger le profil d'un autre membre.
 const columns="id,user_id,nom_complet,telephone,Ville,Fondateur,created_at,role,parrain_id,code_parrain,photo_url,pays";
 try{
  const rows=await api("/rest/v1/profils_busaf?select="+columns+"&user_id=eq."+encodeURIComponent(requestedUserId)+"&limit=1",{method:"GET",timeoutMs:10000});
  if(String(state.userId)!==requestedUserId)return null;
  const profile=Array.isArray(rows)?rows[0]:null;
  if(profile&&String(profile.user_id)===requestedUserId){state.profile=profile;return profile;}
  throw new Error("Aucun profil associé à cette session n'a été trouvé.");
 }catch(e){
  console.warn("Lecture directe du profil BuSAF impossible :",e?.message||e);
  throw new Error("Le profil BuSAF n'a pas pu être chargé. La session est conservée. Vérifie la connexion et réessaie. Détail : "+String(e?.message||"lecture indisponible"));
 }
}

async function ensureMemberProfile(user){
 if(!state.userId||!state.token)return;
 await loadProfile();
 if(state.profile)return;
 const meta=user?.user_metadata||user?.raw_user_meta_data||{};
 const code=String(meta.code_invitation||'').trim().toUpperCase();
 const nom=String(meta.nom_complet||'').trim();
 const tel=String(meta.telephone||'').trim();
 const ville=String(meta.ville||'').trim();
 const pays=String(meta.pays||'').trim();
 if(!code)throw new Error("Le profil BuSAF n'est pas encore configuré : code d'invitation introuvable.");
 const parrains=await api("/rest/v1/rpc/busaf_trouver_parrain",{method:"POST",body:JSON.stringify({p_code:code})});
 const parrain=Array.isArray(parrains)?parrains[0]:null;
 if(!parrain)throw new Error("Le code parrain utilisé à l'inscription est invalide ou introuvable.");
 const nouveauCode="BUSAF-"+state.userId.replace(/-/g,"").slice(0,8).toUpperCase();
 try{
   const rows=await api("/rest/v1/profils_busaf",{method:"POST",headers:{"Prefer":"return=representation"},body:JSON.stringify({
     user_id:state.userId,nom_complet:nom||state.email.split("@")[0],telephone:tel,Ville:ville,pays,role:"membre",parrain_id:parrain.id,code_parrain:nouveauCode,photo_url:null
   })});
   state.profile=Array.isArray(rows)?rows[0]:rows;
 }catch(insertError){
   // Le profil peut déjà exister même si la première lecture a échoué.
   if(!/duplicate key|unique constraint|23505/i.test(insertError.message||""))throw insertError;
   await loadProfile();
   if(!state.profile?.id)throw new Error("Ton profil BuSAF existe déjà, mais sa lecture a échoué. Recharge la page puis reconnecte-toi ; aucun nouveau profil n'a été créé.");
 }
 if(!state.profile?.id)throw new Error("Le profil BuSAF n'a pas pu être chargé. Réessaie la connexion.");
 saveState();
}

async function restoreAuthenticatedSessionCore(){
  const storedToken=localStorage.getItem("busaf_access_token")||"";
  const storedRefresh=localStorage.getItem("busaf_refresh_token")||"";
  if(!storedToken&&!storedRefresh){
    state.userId=""; state.email=""; state.token=""; state.profile=null;
    return false;
  }
  // Chemin rapide : si le jeton mémorisé est encore valide, la lecture RLS du
  // profil authentifie déjà la session. Évite un aller-retour /auth/v1/user
  // supplémentaire à chaque ouverture sur mobile.
  const savedUserId=localStorage.getItem("busaf_user_id")||"";
  if(storedToken&&savedUserId){
    state.userId=savedUserId;
    state.email=localStorage.getItem("busaf_email")||"";
    state.token=storedToken;
    try{
      await loadProfile();
      if(state.profile?.id)return true;
    }catch(fastProfileError){
      console.warn("Reprise rapide BuSAF indisponible, vérification Auth classique :",fastProfileError.message||fastProfileError);
      state.profile=null;
    }
  }
  try{
    let user=null;
    if(storedToken){
      state.token=storedToken;
      try{ user=await api("/auth/v1/user",{method:"GET",timeoutMs:20000}); }
      catch(e){ console.warn("Jeton BuSAF à renouveler :",e.message||e); }
    }
    if(!user?.id && storedRefresh){
      // Renouvelle la session expirée sans obliger le membre à se reconnecter.
      state.token="";
      // Chrome peut ouvrir plusieurs onglets : un autre onglet peut avoir
      // renouvelé le refresh token entre-temps. Toujours relire le jeton partagé.
      let refreshToUse=localStorage.getItem("busaf_refresh_token")||storedRefresh;
      const renewSession=(token)=>api("/auth/v1/token?grant_type=refresh_token",{
        method:"POST",timeoutMs:20000,
        headers:{Authorization:"Bearer "+SUPABASE_KEY},
        body:JSON.stringify({refresh_token:token})
      });
      let refreshed;
      try{
        refreshed=await renewSession(refreshToUse);
      }catch(refreshError){
        const latestRefresh=localStorage.getItem("busaf_refresh_token")||"";
        const latestAccess=localStorage.getItem("busaf_access_token")||"";
        // Si un autre onglet a fait la rotation, utiliser ses nouveaux jetons.
        if(latestRefresh && latestRefresh!==refreshToUse){
          refreshToUse=latestRefresh;
          refreshed=await renewSession(refreshToUse);
        }else if(latestAccess && latestAccess!==storedToken){
          state.token=latestAccess;
          user=await api("/auth/v1/user",{method:"GET",timeoutMs:12000});
        }else{
          throw refreshError;
        }
      }
      if(user?.id){
        // L'autre onglet a déjà établi une session valide.
      }else{
        if(!refreshed?.access_token||!refreshed?.user?.id)throw new Error("Renouvellement de session impossible.");
        state.token=refreshed.access_token;
        localStorage.setItem("busaf_access_token",refreshed.access_token);
        if(refreshed.refresh_token)localStorage.setItem("busaf_refresh_token",refreshed.refresh_token);
        user=refreshed.user;
      }
    }
    if(!user?.id)throw new Error("La session a expiré. Connecte-toi à nouveau.");
    state.userId=user.id;
    state.email=user.email||localStorage.getItem("busaf_email")||"";
    localStorage.setItem("busaf_user_id",state.userId);
    localStorage.setItem("busaf_email",state.email);
    // Le profil peut répondre plus lentement que l'authentification sur mobile.
    let profileError=null;
    for(let attempt=0;attempt<2;attempt++){
      try{ await loadProfile(); profileError=null; break; }
      catch(err){ profileError=err; if(attempt===0)await new Promise(resolve=>setTimeout(resolve,700)); }
    }
    if(!state.profile){
      if(profileError)throw profileError;
      throw new Error("Profil BuSAF introuvable.");
    }
    // Conserver l’espace actif lors d’une reprise de session; start/login/signup gèrent leur navigation.
    return true;
  }catch(e){
    console.warn("Restauration de session BuSAF impossible :",e.message||e);
    const msg=String(e?.message||"").toLowerCase();
    const invalidSession=/invalid.*refresh|refresh.*invalid|refresh token.*not found|session a expiré|token is expired|jwt expired|invalid jwt/.test(msg);
    if(invalidSession){
      const latestRefresh=localStorage.getItem("busaf_refresh_token")||"";
      const latestAccess=localStorage.getItem("busaf_access_token")||"";
      const latestUserId=localStorage.getItem("busaf_user_id")||"";
      // Un autre onglet peut avoir écrit une nouvelle session : ne l'accepter qu'après vérification Auth.
      if(latestAccess&&latestAccess!==storedToken){
        state.token=latestAccess;
        try{
          const latestUser=await api("/auth/v1/user",{method:"GET",timeoutMs:12000});
          if(latestUser?.id){
            state.userId=latestUser.id;
            state.email=latestUser.email||localStorage.getItem("busaf_email")||"";
            await loadProfile();
            if(state.profile)return true;
          }
        }catch(_){}
      }
      // Si seul le refresh token a changé, tenter une fois le jeton partagé le plus récent.
      if(latestRefresh&&latestRefresh!==storedRefresh){
        try{
          state.token="";
          const latestSession=await api("/auth/v1/token?grant_type=refresh_token",{
            method:"POST",timeoutMs:15000,
            headers:{Authorization:"Bearer "+SUPABASE_KEY},
            body:JSON.stringify({refresh_token:latestRefresh})
          });
          if(latestSession?.access_token&&latestSession?.user?.id){
            state.token=latestSession.access_token;
            state.userId=latestSession.user.id;
            state.email=latestSession.user.email||localStorage.getItem("busaf_email")||"";
            localStorage.setItem("busaf_access_token",latestSession.access_token);
            if(latestSession.refresh_token)localStorage.setItem("busaf_refresh_token",latestSession.refresh_token);
            localStorage.setItem("busaf_user_id",state.userId);
            localStorage.setItem("busaf_email",state.email);
            try{await loadProfile();}catch(_){}
            if(state.profile)return true;
          }
        }catch(_){}
      }
      // Aucun jeton utilisable : demander une nouvelle connexion, sans toucher au profil ni aux données métier.
      if((localStorage.getItem("busaf_refresh_token")||"")===storedRefresh&&
         (localStorage.getItem("busaf_access_token")||"")===storedToken){
        localStorage.removeItem("busaf_access_token");
        localStorage.removeItem("busaf_refresh_token");
        localStorage.removeItem("busaf_user_id");
      }
      state.userId="";
      state.token="";
      state.profile=null;
      state.sessionRestoreWarning="Ta session a expiré. Reconnecte-toi : ton profil et tes données BuSAF sont conservés.";
      state.screen="login";
      history.replaceState({busafScreen:"login"},"",location.pathname+"#login");
      if(document.getElementById("app"))render();
      return false;
    }
    // Une panne réseau ou un délai serveur ne doit jamais déconnecter le membre.
    const savedUserId=localStorage.getItem("busaf_user_id")||"";
    if(savedUserId){
      state.userId=savedUserId;
      state.email=localStorage.getItem("busaf_email")||"";
      state.token=storedToken;
      state.sessionRestoreWarning="Connexion au serveur lente. Ton compte reste mémorisé; réessaie dans un instant.";
      return true;
    }
    return false;
  }
}

let busafSessionRestorePromise=null;
async function restoreAuthenticatedSession(){
 if(busafSessionRestorePromise)return busafSessionRestorePromise;
 // Sérialise le renouvellement entre les onglets du même navigateur.
 // Supabase fait tourner les refresh tokens : deux onglets qui renouvellent
 // simultanément le même jeton peuvent invalider la session de l'autre.
 const run=()=>restoreAuthenticatedSessionCore();
 const task=(async()=>{
  if(navigator.locks&&typeof navigator.locks.request==="function"){
   return await navigator.locks.request("busaf-auth-session-refresh",{mode:"exclusive"},run);
  }
  return await run();
 })();
 busafSessionRestorePromise=task;
 try{return await task;}
 finally{if(busafSessionRestorePromise===task)busafSessionRestorePromise=null;}
}

async function handlePasswordRecovery(){
  const hash=location.hash.replace(/^#/,"");
  if(!hash)return false;
  const params=new URLSearchParams(hash);
  if(params.get("type")!=="recovery" || !params.get("access_token"))return false;
  const recoveryToken=params.get("access_token");
  state.token=recoveryToken;
  try{
    const user=await api("/auth/v1/user",{method:"GET"});
    state.userId=user?.id||""; state.email=user?.email||"";
    openModal("🔑 Nouveau mot de passe",`<div class="notice success">Choisis maintenant un nouveau mot de passe pour ton compte BuSAF.</div><label>Nouveau mot de passe</label><input id="newPassword" type="password" minlength="6" autocomplete="new-password"><label>Confirmer</label><input id="newPassword2" type="password" minlength="6" autocomplete="new-password"><button class="btn" onclick="saveNewPassword()">ENREGISTRER LE NOUVEAU MOT DE PASSE</button>`);
    return true;
  }catch(e){
    state.token="";
    openModal("❌ Lien invalide",`<div class="notice error">Le lien de récupération est expiré ou invalide. Demande un nouveau lien.</div><button class="btn" onclick="closeModal();setScreen('login')">RETOUR À LA CONNEXION</button>`);
    return true;
  }
}

async function saveNewPassword(){
  const a=document.getElementById("newPassword")?.value||"";
  const b=document.getElementById("newPassword2")?.value||"";
  if(a.length<6){alert("Le nouveau mot de passe doit contenir au moins 6 caractères.");return;}
  if(a!==b){alert("Les deux mots de passe ne correspondent pas.");return;}
  try{
    await api("/auth/v1/user",{method:"PUT",body:JSON.stringify({password:a})});
    localStorage.removeItem("busaf_access_token"); localStorage.removeItem("busaf_refresh_token"); localStorage.removeItem("busaf_user_id"); localStorage.removeItem("busaf_email");
    state.token="";state.userId="";state.email="";state.profile=null;
    closeModal(); history.replaceState({busafScreen:"login"},"",location.pathname+"#login"); state.screen="login"; render();
    openModal("✅ Mot de passe modifié",`<div class="notice success">Ton mot de passe a été modifié. Connecte-toi avec le nouveau mot de passe.</div><button class="btn" onclick="closeModal()">OK</button>`);
  }catch(e){alert("❌ "+(e.message||"Impossible de modifier le mot de passe."));}
}

let busafLoginInProgress=false;
async function login(e){
 e.preventDefault();
 if(busafLoginInProgress)return;
 busafLoginInProgress=true;
 const email=document.getElementById("loginEmail").value.trim();
 const password=document.getElementById("loginPassword").value;
 const msg=document.getElementById("loginMsg"),btn=document.getElementById("loginBtn");
 btn.disabled=true;btn.textContent="VÉRIFICATION DU COMPTE...";
 msg.className="notice";msg.textContent="Connexion à BuSAF en cours…";
 try{
  const d=await api("/auth/v1/token?grant_type=password",{method:"POST",timeoutMs:20000,headers:{Authorization:"Bearer "+SUPABASE_KEY},body:JSON.stringify({email,password})});
  if(!d.access_token||!d.user?.id)throw new Error("Supabase n'a pas confirmé la session. Vérifie l'adresse et le mot de passe.");
  state.token=d.access_token;state.userId=d.user.id;state.email=email;
  localStorage.setItem("busaf_access_token",state.token);
  if(d.refresh_token)localStorage.setItem("busaf_refresh_token",d.refresh_token);
  localStorage.setItem("busaf_user_id",state.userId);
  localStorage.setItem("busaf_email",email);
  msg.textContent="Compte reconnu. Ouverture de ton espace…";
  let profil=await loadProfile();
  if(!profil?.id){
   await ensureMemberProfile(d.user);
   profil=state.profile;
  }
  if(!profil?.id)throw new Error("Le compte est reconnu, mais le profil BuSAF n'a pas pu être récupéré ou créé à partir des informations d'inscription.");
  saveState();
  addNotification("🔐 Connexion","Connexion réussie sur ton espace BuSAF.","login");
  setScreen("member");
 }catch(err){
  msg.className="notice error";msg.textContent="❌ "+(err?.message||"Connexion impossible.");
  btn.disabled=false;btn.textContent="SE CONNECTER";
 }finally{
  busafLoginInProgress=false;
 }
}

async function signup(e){
 e.preventDefault();
 const fieldValue=(id)=>{const el=document.getElementById(id);return el?String(el.value||"").trim():"";};
 const nom=fieldValue("regNom");
 const email=fieldValue("regEmail").toLowerCase();
 const tel=fieldValue("regTel");
 const ville=fieldValue("regVille");
 const pays=fieldValue("regPays");
 const code=fieldValue("regCode").toUpperCase();
 const password=document.getElementById("regPassword")?.value||"";
 const msg=document.getElementById("regMsg"),btn=document.getElementById("regBtn");
 if(!msg||!btn){console.error("Formulaire BuSAF incomplet.");return;}
 btn.disabled=true;btn.textContent="CRÉATION DU COMPTE...";
 msg.className="notice";msg.textContent="Vérification des informations...";
 try{
  if(!nom||!email||!tel||!pays||!code||!password)throw new Error("Remplis tous les champs obligatoires.");
  if(password.length<6)throw new Error("Le mot de passe doit contenir au moins 6 caractères.");

  const parrains=await api("/rest/v1/rpc/busaf_trouver_parrain",{method:"POST",headers:{Authorization:"Bearer "+SUPABASE_KEY},body:JSON.stringify({p_code:code})});
  const parrain=Array.isArray(parrains)?parrains[0]:null;
  if(!parrain)throw new Error("Code parrain invalide ou introuvable. Vérifie le code et réessaie.");

  msg.textContent="Création sécurisée du compte...";
  const d=await api("/auth/v1/signup",{method:"POST",timeoutMs:25000,headers:{Authorization:"Bearer "+SUPABASE_KEY},body:JSON.stringify({
    email,password,
    data:{nom_complet:nom,telephone:tel,ville,pays,code_invitation:code,code_parrain:code}
  })});
  if(!d.user?.id)throw new Error("Supabase n'a pas confirmé la création du compte.");
  if(Array.isArray(d.user.identities)&&d.user.identities.length===0){
    throw new Error("Cette adresse e-mail possède déjà un compte. Utilise « Se connecter » ou « Mot de passe oublié ».");
  }

  // Le déclencheur PostgreSQL crée déjà le profil BuSAF lors de la création Auth.
  // Ne surtout pas réinsérer ce profil depuis le navigateur : cela créait un doublon.
  if(!d.access_token){
    state.userId="";state.token="";state.profile=null;state.email=email;
    msg.className="notice success";
    msg.textContent="Compte créé. Vérifie ta boîte e-mail et confirme ton adresse avant de te connecter.";
    btn.disabled=false;btn.textContent="COMPTE CRÉÉ";
    openModal("📩 Confirme ton adresse e-mail",`<div class="notice success">Ton compte BuSAF et ton profil membre ont été créés. Ouvre le message envoyé à <strong>${esc(email)}</strong>, confirme ton adresse, puis connecte-toi.</div><button class="btn" onclick="closeModal();setScreen('login')">ALLER À LA CONNEXION</button>`);
    return;
  }

  state.userId=d.user.id;state.email=email;state.token=d.access_token;
  localStorage.setItem("busaf_user_id",state.userId);
  localStorage.setItem("busaf_email",email);
  localStorage.setItem("busaf_access_token",d.access_token);
  if(d.refresh_token)localStorage.setItem("busaf_refresh_token",d.refresh_token);

  msg.textContent="Profil BuSAF créé automatiquement. Ouverture de ton espace...";
  const profil=await loadProfile();
  if(!profil?.id)throw new Error("Le compte Auth est créé, mais le profil BuSAF automatique n'est pas encore visible. Ne recrée pas le compte ; réessaie de te connecter dans quelques instants.");
  state.profile=profil;
  localStorage.removeItem("busaf_pending_invite");
  saveState();
  setScreen("member");
 }catch(err){
  const raw=String(err?.message||"");
  msg.className="notice error";
  msg.textContent="❌ "+(/already registered|user already exists|email already/i.test(raw)?"Cette adresse e-mail est déjà utilisée. Connecte-toi ou utilise « Mot de passe oublié ».":raw);
  btn.disabled=false;btn.textContent="CRÉER MON COMPTE";
 }
}
function forgot(){
 openModal("🔑 Mot de passe oublié",`
   <div class="notice">Entre l'adresse e-mail utilisée pour ton compte BuSAF. Si elle existe, Supabase enverra le lien de récupération.</div>
   <label>Adresse e-mail</label><input id="forgotEmail" type="email" autocomplete="email" placeholder="exemple@email.com">
   <button class="btn" onclick="sendForgotPassword()">ENVOYER LE LIEN</button>
   <button class="btn alt" onclick="closeModal()">ANNULER</button>
 `);
}
async function sendForgotPassword(){
 const email=document.getElementById("forgotEmail")?.value.trim();
 if(!email){alert("Adresse e-mail obligatoire.");return;}
 try{
  const redirectTo=location.origin+location.pathname;
  await api("/auth/v1/recover?redirect_to="+encodeURIComponent(redirectTo),{method:"POST",headers:{Authorization:"Bearer "+SUPABASE_KEY},body:JSON.stringify({email})});
  closeModal();
  openModal("📩 Demande envoyée",`<div class="notice success">Si cette adresse correspond à un compte BuSAF, les instructions de récupération ont été envoyées.</div><button class="btn" onclick="closeModal()">OK</button>`);
 }catch(e){alert("❌ "+e.message)}
}
function confirmLogout(){
 if(!state.token || !state.userId){ setScreen("public"); return; }
 openModal("🔐 Vérification avant déconnexion", `
  <div class="notice warning">Pour protéger ton compte, confirme ton adresse e-mail et ton mot de passe avant de te déconnecter.</div>
  <label>E-mail du compte connecté</label>
  <input id="logoutEmail" type="email" autocomplete="username" required value="${esc(state.email||"")}">
  <label>Mot de passe actuel</label>
  <div class="password-field"><input id="logoutPassword" type="password" autocomplete="current-password" required placeholder="Entre ton mot de passe"><button class="password-toggle" type="button" onclick="togglePasswordVisibility('logoutPassword',this)" aria-label="Afficher le mot de passe">👁️</button></div>
  <div id="logoutVerifyMsg" class="notice hidden"></div>
  <div class="row">
   <button class="btn alt" type="button" onclick="closeModal()">ANNULER</button>
   <button class="btn red" id="logoutVerifyBtn" type="button" onclick="verifyAndLogout()">VÉRIFIER ET ME DÉCONNECTER</button>
  </div>
 `);
}
function logout(){ confirmLogout(); }
async function verifyAndLogout(){
 const email=String(document.getElementById("logoutEmail")?.value||"").trim().toLowerCase();
 const password=document.getElementById("logoutPassword")?.value||"";
 const msg=document.getElementById("logoutVerifyMsg");
 const btn=document.getElementById("logoutVerifyBtn");
 const currentEmail=String(state.email||"").trim().toLowerCase();
 const showError=(message)=>{if(msg){msg.className="notice error";msg.textContent="❌ "+message;}};
 if(!email||!password){showError("Entre l’adresse e-mail et le mot de passe de ton compte.");return;}
 if(email!==currentEmail){showError("L’adresse e-mail doit correspondre au compte actuellement connecté.");return;}
 if(!state.userId||!state.token){showError("La session BuSAF n’est plus active. Reconnecte-toi.");return;}
 if(btn){btn.disabled=true;btn.textContent="VÉRIFICATION…";}
 if(msg){msg.className="notice";msg.textContent="Vérification sécurisée auprès de Supabase…";}
 try{
  const verified=await api("/auth/v1/token?grant_type=password",{method:"POST",timeoutMs:20000,headers:{Authorization:"Bearer "+SUPABASE_KEY},body:JSON.stringify({email,password})});
  if(!verified?.access_token||!verified?.user?.id||String(verified.user.id)!==String(state.userId)||String(verified.user.email||"").trim().toLowerCase()!==currentEmail){
   throw new Error("Les identifiants ne correspondent pas au compte actuellement connecté.");
  }
  // Transmet le jeton temporaire à la fermeture : les deux révocations serveur
  // seront lancées en parallèle, sans bloquer l'écran de déconnexion local.
  await performLogout(verified.access_token);
 }catch(e){
  showError(e?.message||"Vérification impossible. Vérifie ton e-mail et ton mot de passe.");
  if(btn){btn.disabled=false;btn.textContent="VÉRIFIER ET ME DÉCONNECTER";}
 }
}
async function performLogout(verificationToken=""){
 const oldEmail=state.email;
 const oldToken=state.token;
 try{ if(typeof logBusafEvent==="function") logBusafEvent("logout","Déconnexion",{email:oldEmail}); }catch(e){}
 // Ferme immédiatement l'accès local : les appels réseau de révocation ne bloquent
 // plus l'utilisateur si Auth met plusieurs secondes à répondre.
 localStorage.removeItem("busaf_access_token");
 localStorage.removeItem("busaf_refresh_token");
 localStorage.removeItem("busaf_user_id");
 localStorage.removeItem("busaf_email");
 state.token=""; state.userId=""; state.email=""; state.profile=null; state.screen="public";
 closeModal();
 render();
 const revoke=(token)=>api("/auth/v1/logout?scope=local",{method:"POST",timeoutMs:15000,headers:{Authorization:"Bearer "+token}});
 const tasks=[];
 if(oldToken)tasks.push(revoke(oldToken));
 if(verificationToken&&verificationToken!==oldToken)tasks.push(revoke(verificationToken));
 // Les jetons locaux et le refresh token ont déjà été effacés. On tente ensuite
 // de révoquer les deux sessions serveur en parallèle, sans retarder l'écran public.
 Promise.allSettled(tasks).then(results=>{
  if(results.some(x=>x.status==="rejected"))console.warn("BuSAF : session locale fermée; une révocation serveur n'a pas été confirmée.",results);
 });
}
function addNotification(title,text,type="info"){
 state.notifications.unshift({id:Date.now()+Math.random(),title,text,type,date:new Date().toLocaleString("fr-FR"),read:false});
 state.notifications=state.notifications.slice(0,100); saveState();
}
function monthKey(d=new Date()){return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`;}
function dayKey(d=new Date()){return d.toISOString().slice(0,10);}
function monthlySalesCount(){const k=monthKey();const rows=Array.isArray(state.sales)?state.sales:[];return rows.filter(x=>x&&monthKey(new Date(x.date))===k).reduce((a,x)=>a+Number(x.qty||0),0);}
function dailySalesCount(){const k=dayKey();const rows=Array.isArray(state.sales)?state.sales:[];return rows.filter(x=>x&&dayKey(new Date(x.date))===k).reduce((a,x)=>a+Number(x.qty||0),0);}
function totalSalesCount(){const rows=Array.isArray(state.sales)?state.sales:[];return rows.reduce((a,x)=>a+Number(x.qty||0),0);}
async function loadMemberSalesProgress(){
 const profileId=state.profile?.id;
 const ids=["memberPartnerProgress","partnerMonthCount","member100Progress","partnerTotalCount"];
 const update=(id,value)=>{const el=document.getElementById(id);if(el)el.textContent=value;};
 const bar=(id,value)=>{const el=document.getElementById(id);if(el)el.style.width=Math.min(100,Math.max(0,value))+"%";};
 const apply=v=>{
  update("memberPartnerProgress",Math.min(v.month,10)+"/10");
  update("memberPartnerProgressText",v.month+" ventes validées ce mois sur 10");
  bar("memberPartnerProgressBar",v.month*10);
  update("member100Progress",Math.min(v.total,100)+"/100");
  update("member100ProgressText",v.total+" ventes validées au total");
  update("partnerMonthCount",String(v.month));update("partnerTotalCount",String(v.total));bar("partnerProgressBar",v.month*10);bar("member100ProgressBar",v.total);
  updateProgressMessage(v.month>=10?"Objectif PARTNER atteint selon les ventes confirmées dans Supabase.":"Données réelles des ventes confirmées chargées depuis Supabase.");
 };
 if(!state.userId||!state.profile?.id||!state.token){
  for(const id of ids)update(id,"Connexion requise");
  updateProgressMessage("Connecte-toi pour vérifier tes ventes.");return;
 }
 const cached=window.__busafSalesProgressCache;
 if(cached&&cached.profileId===profileId&&Date.now()-cached.at<20000){apply(cached);return;}
 const pending=window.__busafSalesProgressPromise;
 if(pending&&pending.profileId===profileId){try{const v=await pending.promise;if(v)apply(v);}catch(_){}return;}
 const task=(async()=>{
  const data=await api("/rest/v1/rpc/busaf_progression_ventes",{method:"POST",body:JSON.stringify({}),timeoutMs:12000});
  const row=Array.isArray(data)?data[0]:data;
  if(!row||typeof row!=="object")throw new Error("Réponse de progression invalide.");
  if(String(state.profile?.id||"")!==String(profileId))return null;
  const value={profileId,month:Math.max(0,Number(row.mois||0)),total:Math.max(0,Number(row.total||0)),at:Date.now()};
  window.__busafSalesProgressCache=value;apply(value);return value;
 })();
 window.__busafSalesProgressPromise={profileId,promise:task};
 try{await task;}
 catch(e){
  const msg="Chargement impossible : "+(e.message||"Erreur Supabase");
  for(const id of ids)update(id,"—");
  const a=document.getElementById("memberPartnerProgressText");if(a)a.textContent=msg;
  const b=document.getElementById("member100ProgressText");if(b)b.textContent=msg;
  updateProgressMessage(msg);
 }
 finally{if(window.__busafSalesProgressPromise?.promise===task)window.__busafSalesProgressPromise=null;}
 function updateProgressMessage(value){const el=document.getElementById("partnerProgressMessage");if(el)el.textContent=value;}
}

function hasBoughtProduct(id){return state.orders.some(o=>['stock','direct','first_purchase','yengapay_purchase'].includes(o.mode) && String(o.productId)===String(id));}
function directResale(id){
 const p=productForId(id);
 if(!p)return;
 openModal('💰 Revente',`<div class="notice">Produit : <strong>${esc(p.nom||p.name||'Produit BuSAF')}</strong><br>La revente réelle doit être validée côté serveur avant de créditer un solde.</div><button class="btn" onclick="closeModal();setScreen('stockMarket')">VOIR MON DÉPÔT</button><button class="btn alt" onclick="closeModal()">FERMER</button>`);
}
async function buyProduct(id,mode){
 if(mode==='direct'){if(!state.userId||!state.token){openModal("Connexion requise",'<div class="notice warning">Crée un compte et connecte-toi avant toute opération.</div><button class="btn" onclick="closeModal();setScreen(\'signup\')">CRÉER MON COMPTE</button>');return;}if(!(await busafRequireTraining()))return;directResale(id);return;}
 // Tous les achats passent par le contrôle serveur : compte, formation,
 // premier achat auprès du parrain direct et création du paiement.
 return startMarketPurchase(id);
}

function canInvite(){return Boolean(state.userId&&state.profile);}
function invitationCode(){return String(state.profile?.code_parrain||"").trim()||(state.userId?`BUSAF-${state.userId.replace(/-/g,"").slice(0,8).toUpperCase()}`:"BUSAF-MEMBRE");}
function invitationLink(){return `${location.origin}${location.pathname}#signup?invite=${encodeURIComponent(invitationCode())}`;}
function invitationText(){return `🌍 Rejoins BuSAF / Business Africain.\nDécouvre le Marché BuSAF et crée ton compte avec mon invitation.\n👉 ${invitationLink()}\n🔑 Code : ${invitationCode()}`;}
async function copyInvitation(kind){
 const value=kind==="code"?invitationCode():invitationLink();
 try{await navigator.clipboard.writeText(value);openModal("Invitation copiée",`<div class="notice success">${kind==="code"?"Ton code d’invitation":"Ton lien d’invitation"} a été copié.</div><button class="btn" onclick="closeModal()">OK</button>`)}catch(e){openModal("Copie manuelle",`<p>Copie ce contenu :</p><textarea readonly>${esc(value)}</textarea><button class="btn" onclick="closeModal()">OK</button>`)}
}
async function shareInvitation(){
 if(!canInvite()){openModal("Invitation impossible",`<div class="notice warning">Connecte-toi à ton compte BuSAF pour obtenir ton code de parrainage.</div><button class="btn" onclick="closeModal();setScreen('login')">SE CONNECTER</button>`);return;}
 const text=invitationText();
 if(navigator.share){try{await navigator.share({title:"Invitation BuSAF",text});return;}catch(e){if(e.name==="AbortError")return;}}
 openModal("Partager mon invitation",`<div class="notice">Le partage direct n'est pas disponible ici. Copie le lien ou le message ci-dessous.</div><textarea readonly>${esc(text)}</textarea><button class="btn" onclick="copyInvitation('link')">COPIER LE LIEN</button><button class="btn alt" onclick="copyInvitation('code')">COPIER LE CODE</button><button class="btn alt" onclick="closeModal()">FERMER</button>`);
}
function invite(){
 if(!canInvite()){openModal("Invitation impossible",`<div class="notice warning">Connecte-toi à ton compte BuSAF pour obtenir ton code de parrainage.</div><button class="btn" onclick="closeModal();setScreen('login')">SE CONNECTER</button>`);return;}
 openModal("👥 Partager mon invitation",`<div class="rule"><h3>🔑 Mon code</h3><input readonly value="${esc(invitationCode())}"></div><div class="rule"><h3>🔗 Mon lien personnel</h3><input readonly value="${esc(invitationLink())}"></div><button class="btn" onclick="copyInvitation('link')">📋 COPIER LE LIEN</button><button class="btn alt" onclick="copyInvitation('code')">🔑 COPIER LE CODE</button><button class="btn" onclick="shareInvitation()">📲 PARTAGER MON INVITATION</button><div class="notice">La personne ouvre ton lien, crée son compte et BuSAF enregistre automatiquement ton invitation.</div>`);
}

const BUSAF_FOUNDER_PROFILE_ID="bdd32499-1bb5-4c41-ab47-86dfd4428e4d";
const BUSAF_FOUNDER_AUTH_ID="28fa031b-ae16-4f6e-9fc3-cb5ba4bbbbd3";
function isFounder(){
 return String(state.profile?.role||"").toLowerCase()==="fondateur"
   || String(state.profile?.id||"")===BUSAF_FOUNDER_PROFILE_ID
   || String(state.userId||"")===BUSAF_FOUNDER_AUTH_ID;
}
function marketCanPublish(){return isFounder();}
function founderProfileId(){
 return String(state.profile?.id||"")===BUSAF_FOUNDER_PROFILE_ID
   ? BUSAF_FOUNDER_PROFILE_ID
   : (isFounder()?BUSAF_FOUNDER_PROFILE_ID:String(state.profile?.id||""));
}

async function createMeeting(){
 const general=isFounder();
 openModal("➕ Créer une réunion",`<div class="notice">${general?"En tant que fondateur, tu peux convoquer la réunion générale.":"Tu peux créer une réunion avec tes invités ou tes clients."}</div><label>Type</label><select id="meetingType">${general?"<option>Réunion générale BuSAF</option>":""}<option>Réunion avec mes invités</option><option>Réunion avec mes clients de boutique</option><option>Réunion nouveau membre</option><option>Réunion Partner / 100 ventes</option></select><label>Date</label><input id="meetingDate" type="date"><label>Heure</label><input id="meetingTime" type="time"><button class="btn" onclick="validateMeeting()">VALIDER</button><button class="btn alt" onclick="closeModal()">ANNULER</button>`);
}
async function validateMeeting(){
 const d=document.getElementById("meetingDate")?.value,t=document.getElementById("meetingTime")?.value,type=document.getElementById("meetingType")?.value;
 if(!d||!t||!type){alert("Choisis le type, la date et l'heure.");return;}
 if(type==="Réunion générale BuSAF"&&!isFounder()){alert("Seul le fondateur peut convoquer la réunion générale.");return;}
 const room='busaf-'+Date.now()+'-'+Math.random().toString(36).slice(2,8);
 try{
  const rows=await api('/rest/v1/busaf_meetings?select=id,type,date,time,room,status,created_by,created_at',{method:'POST',headers:{'Prefer':'return=representation'},body:JSON.stringify({type,date:d,time:t,room,status:'Prévue',created_by:state.userId})});
  const created=Array.isArray(rows)?rows[0]:rows; if(!created?.id)throw new Error('Supabase n’a pas confirmé la création de la réunion.');
  await logSharedBusafEvent('reunion_creee',`🎥 ${type}`,{meeting_id:created.id,date:d,time:t,room});
  await syncMeetingsFromServer(); addNotification('🎥 Nouvelle réunion',`${type} prévue le ${d} à ${t}.`,'meeting'); closeModal();render();
 }catch(e){alert('❌ Réunion impossible : '+(e.message||'Erreur Supabase'));}
}
function closeBusafVideo(){try{if(busafVideoChannel)busafVideoChannel.unsubscribe();}catch(e){} busafVideoChannel=null;for(const pc of busafVideoPeers.values())try{pc.close();}catch(e){}busafVideoPeers.clear();if(busafVideoStream)busafVideoStream.getTracks().forEach(t=>t.stop());busafVideoStream=null;}
function addRemoteVideo(peerId,stream){const grid=document.getElementById('busafRemoteVideos');if(!grid)return;let v=document.getElementById('busaf-remote-'+peerId);if(!v){v=document.createElement('video');v.id='busaf-remote-'+peerId;v.autoplay=true;v.playsInline=true;grid.appendChild(v);}v.srcObject=stream;}
function removeRemoteVideo(peerId){document.getElementById('busaf-remote-'+peerId)?.remove();}
async function createBusafPeer(peerId,initiator,channel){
 if(busafVideoPeers.has(peerId))return busafVideoPeers.get(peerId);
 const pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'},{urls:'stun:stun1.l.google.com:19302'}]});busafVideoPeers.set(peerId,pc);
 if(busafVideoStream)busafVideoStream.getTracks().forEach(t=>pc.addTrack(t,busafVideoStream));
 pc.onicecandidate=e=>{if(e.candidate)channel.send({type:'broadcast',event:'webrtc',payload:{from:busafVideoId,to:peerId,kind:'candidate',candidate:e.candidate}});};
 pc.ontrack=e=>{if(e.streams[0])addRemoteVideo(peerId,e.streams[0]);};
 pc.onconnectionstatechange=()=>{if(['failed','closed','disconnected'].includes(pc.connectionState)){removeRemoteVideo(peerId);busafVideoPeers.delete(peerId);}};
 if(initiator){const offer=await pc.createOffer();await pc.setLocalDescription(offer);await channel.send({type:'broadcast',event:'webrtc',payload:{from:busafVideoId,to:peerId,kind:'offer',sdp:offer}});}
 return pc;
}
async function openBusafVideoRoom(m){
 if(!m?.room){alert('Cette réunion n’a pas de salle vidéo valide.');return;}
 if(!navigator.mediaDevices?.getUserMedia||!window.RTCPeerConnection){openModal('🎥 Vidéo indisponible','<div class="notice error">Ton navigateur ne prend pas en charge WebRTC.</div><button class="btn" onclick="closeModal()">OK</button>');return;}
 try{
  await initBusafRealtime();
 }catch(initError){
  openModal('❌ Réunion vidéo',`<div class="notice error">${esc(initError.message||'Le service de communication BuSAF n’a pas pu démarrer.')}</div><button class="btn" onclick="closeModal()">OK</button>`);
  return;
 }
 try{
  closeBusafVideo();busafVideoStream=await navigator.mediaDevices.getUserMedia({video:true,audio:true});
  openModal('🎥 '+esc(m.type),`<div class="video-room"><div class="notice success">${esc(m.date)} à ${esc(m.time)} — réunion BuSAF</div><video id="busafLocalVideo" class="video-local" autoplay playsinline muted></video><div id="busafRemoteVideos" class="video-grid"></div><div id="busafVideoStatus" class="video-status">Connexion aux participants…</div><div class="video-controls"><button class="btn" id="busafCamBtn">📷 Caméra</button><button class="btn alt" id="busafMicBtn">🎙️ Micro</button><button class="btn red" id="busafLeaveBtn">📞 QUITTER</button></div></div>`);
  document.getElementById('busafLocalVideo').srcObject=busafVideoStream;
  const realtime=await initBusafRealtime();const channel=realtime.channel('busaf-video-'+m.room,{config:{broadcast:{self:false},presence:{key:busafVideoId}}});if(!channel||typeof channel.on!=='function'||typeof channel.subscribe!=='function')throw new Error('Supabase Realtime n’a pas pu créer le canal de cette réunion.');busafVideoChannel=channel;
  channel.on('presence',{event:'sync'},async()=>{try{const ps=channel.presenceState();for(const key of Object.keys(ps)){if(key===busafVideoId)continue;await createBusafPeer(key,busafVideoId<key,channel);}const el=document.getElementById('busafVideoStatus');if(el)el.textContent=`${Object.keys(ps).length} participant(s) connecté(s).`;}catch(err){console.error('Erreur présence WebRTC',err);const el=document.getElementById('busafVideoStatus');if(el)el.textContent='Connexion aux participants impossible. Réessaie.';}});
  channel.on('broadcast',{event:'webrtc'},async({payload})=>{try{if(!payload||payload.to!==busafVideoId)return;const pc=await createBusafPeer(payload.from,false,channel);if(payload.kind==='offer'){await pc.setRemoteDescription(payload.sdp);const answer=await pc.createAnswer();await pc.setLocalDescription(answer);await channel.send({type:'broadcast',event:'webrtc',payload:{from:busafVideoId,to:payload.from,kind:'answer',sdp:answer}});}else if(payload.kind==='answer'&&!pc.currentRemoteDescription){await pc.setRemoteDescription(payload.sdp);}else if(payload.kind==='candidate'){try{await pc.addIceCandidate(payload.candidate);}catch(e){}}}catch(err){console.error('Erreur signalisation WebRTC',err);const el=document.getElementById('busafVideoStatus');if(el)el.textContent='La connexion vidéo a rencontré une erreur.';}});
  await new Promise((resolve,reject)=>{let done=false;const timer=setTimeout(()=>{if(!done){done=true;reject(new Error('Délai dépassé : Supabase Realtime ne répond pas.'));}},12000);channel.subscribe(async status=>{if(status==='SUBSCRIBED'){try{await channel.track({user_id:state.userId,name:state.profile?.nom_complet||state.email||'Membre'});if(!done){done=true;clearTimeout(timer);resolve();}}catch(e){if(!done){done=true;clearTimeout(timer);reject(e);}}}else if(status==='CHANNEL_ERROR'||status==='TIMED_OUT'||status==='CLOSED'){if(!done){done=true;clearTimeout(timer);reject(new Error('Connexion au canal vidéo impossible ('+status+').'));}}});});
  document.getElementById('busafCamBtn').onclick=()=>{const t=busafVideoStream?.getVideoTracks()[0];if(t){t.enabled=!t.enabled;document.getElementById('busafCamBtn').textContent=t.enabled?'📷 Caméra':'🚫 Caméra';}};
  document.getElementById('busafMicBtn').onclick=()=>{const t=busafVideoStream?.getAudioTracks()[0];if(t){t.enabled=!t.enabled;document.getElementById('busafMicBtn').textContent=t.enabled?'🎙️ Micro':'🔇 Micro';}};
  document.getElementById('busafLeaveBtn').onclick=()=>{closeBusafVideo();closeModal();};
 }catch(e){closeBusafVideo();openModal('❌ Réunion vidéo',`<div class="notice error">${esc(e.message||'Impossible d’accéder à la caméra ou au microphone.')}</div><button class="btn" onclick="closeModal()">OK</button>`);}
}
async function joinMeeting(i){await syncMeetingsFromServer();const m=state.meetings[i]||state.meetings.find(x=>String(x.id)===String(i));if(!m)return;await openBusafVideoRoom(m);}
async function toggleMedia(type){if(!navigator.mediaDevices?.getUserMedia){alert('Ton navigateur ne permet pas la caméra ou le microphone.');return;}try{const s=await navigator.mediaDevices.getUserMedia(type==='camera'?{video:true,audio:false}:{video:false,audio:true});s.getTracks().forEach(t=>t.stop());openModal(type==='camera'?'Caméra':'Micro',`<div class="notice success">${type==='camera'?'Caméra':'Microphone'} autorisé.</div><button class="btn" onclick="closeModal()">OK</button>`);}catch(e){openModal('Accès refusé',`<div class="notice error">Autorisation ${type==='camera'?'caméra':'microphone'} refusée.</div><button class="btn" onclick="closeModal()">OK</button>`);}}

function tile([id,ico,label]){
 if(id==="logout")return `<button class="tile logout-tile" onclick="logout()"><span class="ico">${ico}</span>${label}</button>`;
 return `<button class="tile" onclick="setScreen('${id}')"><span class="ico">${ico}</span>${label}</button>`;
}

function publicHome(){
 const list=currentProducts().slice(0,6).map(publicProductView).join('');
 if(!state.boutiqueCatalogLoaded&&!state.boutiqueCatalogLoading){
  loadBoutiqueCatalog().then(()=>{if(state.screen==='public')render();}).catch(e=>console.warn('Catalogue physique sur l’accueil:',e));
 }
 const physicalList=(state.boutiqueCatalog||[]).slice(0,4).map(boutiquePublicCard).join('');
 return `<div class="public-v2">
  <section class="public-v2-hero">
   <div class="public-v2-copy"><span>LE COMMERCE NUMÉRIQUE AFRICAIN</span><h1>Achète. Vends.<br><em>Développe ton activité.</em></h1><p>Découvre des produits numériques, réalise tes achats et développe tes revenus grâce à la revente et au parrainage.</p>
    <div class="public-v2-motivation"><div class="busaf-motivation-photo"><span class="busaf-motivation-watermark" aria-hidden="true">B</span><img src="https://assets.weforum.org/article/image/APc0-70JZWFKgYbUea30PmQdF12tNBhlaYSrseR9xmc.jpeg" alt="Des entrepreneuses africaines travaillent ensemble" loading="lazy"></div><div><small>TA MOTIVATION, TON AVENIR</small><strong>Chaque grande réussite commence par un premier pas.</strong><span>Ose apprendre, passe à l’action et fais grandir ton projet avec BuSAF.</span></div></div>
    <div class="public-v2-cta"><button onclick="setScreen('market')">Marché numérique <b>→</b></button><button onclick="setScreen('signup')">Créer mon compte</button></div>
   </div>
   <div class="public-v2-points"><span>✓ Marché de produits numériques</span><span>✓ Suivi des achats et commandes</span><span>✓ Opérations validées avec transparence</span></div>
  </section>
  <section class="public-v2-market"><div class="public-v2-heading"><div><small>NOTRE SÉLECTION</small><h2>À découvrir sur le marché</h2></div><button onclick="setScreen('market')">Tout voir →</button></div>
   <div class="public-v2-products">${list||`<div class="empty">${state.marketCatalogLoaded?"Aucun produit disponible pour le moment.":"Chargement des produits BuSAF…"}</div>`}</div>
  </section>
  <section class="public-v2-market public-v2-physical"><div class="public-v2-heading"><div><small>AUTRES ARTICLES À DÉCOUVRIR</small><h2>Produits physiques</h2></div><button onclick="setScreen('boutiques')">Voir tous les articles →</button></div>
   <div class="public-v2-products">${physicalList||`<div class="empty">${state.boutiqueCatalogLoaded?"Aucun produit physique publié pour le moment.":"Chargement des articles physiques…"}</div>`}</div>
   <p class="small">Consultation libre. Un compte est nécessaire pour contacter un vendeur. Aucun achat ni paiement ne peut être effectué depuis cette consultation publique.</p>
  </section>
  <section class="public-v2-journey"><div class="public-v2-journey-heading"><small>TON PARCOURS AVEC BuSAF</small><h2>Des étapes simples pour avancer.</h2><p>Découvre les possibilités de la plateforme et progresse à ton rythme.</p></div>
   <div class="public-v2-journey-grid">
    <article><span>01</span><b>Crée ton compte avec ton parrain</b><p>Utilise le lien ou le code de la personne qui t’invite afin que ton parrain direct soit bien enregistré.</p></article>
    <article><span>02</span><b>Valide la formation BuSAF</b><p>Réussis les cinq questions de la formation initiale et obtiens ton attestation avant tout achat.</p></article>
    <article><span>03</span><b>Fais ton premier achat chez ton parrain</b><p>Ton premier achat porte sur un produit numérique déjà acheté et confirmé par ton parrain direct. Les achats suivants suivent les règles du Marché BuSAF.</p></article>
   </div>
  </section>
  <section class="public-v2-how"><div><small>POURQUOI BuSAF ?</small><h2>Une plateforme pour passer à l'action.</h2></div>
   <div class="public-v2-feature-grid">
    <button onclick="setScreen('market')"><span>🛍️</span><b>Marché numérique</b><small>Découvre les produits et leurs informations.</small></button>
    <button onclick="setScreen('profits')"><span>💰</span><b>Bénéfices vendeur</b><small>Consulte les conditions de revente et les bénéfices prévus.</small></button>
    <button onclick="setScreen('commissions')"><span>🤝</span><b>Parrainage direct</b><small>Invite des personnes et suis les commissions selon les règles BuSAF.</small></button>
    <button onclick="setScreen('rules')"><span>🛡️</span><b>Conditions claires</b><small>Prends connaissance des règles avant de participer.</small></button>
   </div>
  </section>
  <section class="public-v2-values"><div><small>L’ESPRIT BuSAF</small><h2>La motivation ouvre la voie. L’action fait la différence.</h2><p>Construis avec patience. Informe-toi avant chaque achat. Suis tes résultats et avance avec sérieux. BuSAF est un espace pour entreprendre, apprendre et saisir des opportunités numériques.</p></div><div class="public-v2-values-points">
   <div class="busaf-value-item"><button type="button" onclick="this.parentElement.classList.toggle('is-open')">✓ Apprendre en avançant <span aria-hidden="true">＋</span></button><p>Découvre les produits numériques, lis leurs descriptions et prends le temps de comprendre leur utilité, leur prix et les conditions avant de commencer.</p></div>
   <div class="busaf-value-item"><button type="button" onclick="this.parentElement.classList.toggle('is-open')">✓ Agir avec responsabilité <span aria-hidden="true">＋</span></button><p>Vérifie les informations avant chaque achat ou revente. Engage-toi seulement lorsque tu comprends les conditions et les étapes de l’opération.</p></div>
   <div class="busaf-value-item"><button type="button" onclick="this.parentElement.classList.toggle('is-open')">✓ Développer son réseau direct <span aria-hidden="true">＋</span></button><p>Partage ton code ou ton lien de parrainage pour inviter directement de nouveaux membres. Les commissions éventuelles suivent les règles BuSAF et dépendent des opérations éligibles et validées.</p></div>
   <div class="busaf-value-item"><button type="button" onclick="this.parentElement.classList.toggle('is-open')">✓ Suivre ses opérations clairement <span aria-hidden="true">＋</span></button><p>Consulte dans ton espace les informations disponibles sur tes commandes, achats, ventes, commissions et mouvements de portefeuille. Un paiement n’est considéré comme confirmé qu’après validation effective.</p></div>
  </div></section>
  <section class="public-v2-faq">
   <div class="public-v2-faq-heading"><small>POUR BIEN COMMENCER</small><h2>Les réponses aux questions essentielles.</h2><p>Prends le temps de comprendre BuSAF avant de te lancer.</p></div>
   <div class="public-v2-faq-list">
    <details><summary>Que trouve-t-on sur le marché BuSAF ?</summary><p>Un catalogue de produits numériques avec leurs descriptions, leurs prix et les informations utiles pour faire un choix éclairé.</p></details>
    <details><summary>Comment commencer sur BuSAF ?</summary><p>Explore d’abord le marché. Tu peux ensuite créer ton compte avec les informations demandées et ton code de parrainage, puis accéder à ton espace membre.</p></details>
    <details><summary>Comment fonctionnent la revente et le parrainage ?</summary><p>Les possibilités de revente et les commissions dépendent des règles BuSAF, des conditions d’éligibilité et de la validation effective des opérations. Aucun gain n’est garanti.</p></details>
    <details><summary>Quand une opération est-elle considérée comme confirmée ?</summary><p>Uniquement après sa validation effective. Une opération en attente ne doit pas être considérée comme une vente ou un paiement confirmé.</p></details>
   </div>
  </section>
  <section class="public-v2-bottom"><h2>Ton prochain chapitre peut commencer ici.</h2><p>Fais le premier pas : découvre le marché et rejoins la communauté BuSAF.</p><button onclick="setScreen('signup')">Créer mon compte BuSAF →</button></section>
 </div>`;
}
function founderApp(id,ico,label,desc){
 return `<button class="founder-app" onclick="setScreen('${id}')"><span class="ficon">${ico}</span><b>${label}</b><small>${desc||''}</small></button>`;
}

function founderHome(){
 const name=state.profile?.nom_complet||state.email||'Fondateur';
 const stats=state.founderStats||{};
 const profile=state.profile||{};
 const founderCountry=profile.pays||"Pays non renseigné";
 const founderPhone=profile.telephone||"Téléphone non renseigné";
 const products=Number(stats.products??(Array.isArray(state.marketCatalog)?state.marketCatalog.length:0));
 const members=Number(stats.members??state.invites.length);
 const sales=Number(stats.sales??state.orders.length);
 const pending=Number(stats.pending||0);
 const tile=(id,ico,label,sub,cls)=>`<button class="founder-v2-tile ${cls}" onclick="setScreen('${id}')"><span>${ico}</span><b>${label}</b><small>${sub}</small><i>Ouvrir →</i></button>`;
 return `<div class="founder-v2">
  <section class="founder-v2-hero"><div class="founder-v2-brand"><div><span>BuSAF</span><small>BUSINESS AFRICAIN · ADMINISTRATION</small></div>${workspaceNotificationButton("founder-v2-notif")}</div><div class="founder-v2-founder-profile"><div class="founder-v2-founder-avatar">${profile.photo_url?'<img src="'+esc(profile.photo_url)+'" alt="Photo du fondateur">':'<span>👑</span><small>Photo du fondateur</small>'}</div><div class="founder-v2-welcome"><small>ESPACE FONDATEUR · COMPTE OFFICIEL</small><h1>${esc(name)}</h1><p>👑 Fondateur BuSAF</p><div class="founder-v2-founder-meta">${esc(countryFlag(founderCountry))} ${esc(founderCountry)} · 📱 ${esc(founderPhone)}</div><div class="founder-v2-founder-code" style="display:flex!important;flex-wrap:wrap;align-items:center;gap:6px;width:max-content;max-width:100%;margin-top:10px;padding:9px 12px;background:#fff4cf!important;border:2px solid #e4bd58!important;border-radius:10px;color:#173b29!important;font-size:12px!important;font-weight:1000!important;letter-spacing:.4px;line-height:1.35;visibility:visible!important;opacity:1!important;overflow-wrap:anywhere"><span style="color:#71500b!important">🔑 CODE PARRAIN :</span><strong style="color:#173b29!important;font-size:14px!important">${esc(String(profile.code_parrain||"").trim()||"BUSAF-FONDATEUR")}</strong></div></div></div><p class="founder-v2-intro">Centre de contrôle — pilote les activités réelles de la plateforme.</p>
   <div class="founder-v2-stats"><div class="founder-kpi founder-kpi-members"><span>👥</span><small>MEMBRES INSCRITS</small><b>${members}</b></div><div class="founder-kpi founder-kpi-sales"><span>🛒</span><small>VENTES CONFIRMÉES</small><b>${Number(stats.confirmed||0)}</b></div><div class="founder-kpi founder-kpi-products"><span>📦</span><small>PRODUITS PUBLIÉS</small><b>${products}</b></div><div class="founder-kpi founder-kpi-revenue"><span>💳</span><small>MONTANT CONFIRMÉ</small><b>${money(stats.revenue||0)}</b></div></div>
   <div class="founder-v2-hero-actions"><button class="founder-home-refresh" onclick="refreshFounderHomeStats()">↻ Actualiser les données</button><button onclick="setScreen('founderMembers')">👥 Voir les membres</button></div>
  </section>
  <section class="founder-v2-section founder-v2-activity"><div class="founder-v2-heading"><div><small>VUE D’ENSEMBLE</small><h2>État de la plateforme</h2></div><span>📈</span></div><div class="founder-v2-bars"><div><span>Produits</span><i><b style="width:${Math.min(100,products?100:0)}%"></b></i><strong>${products}</strong></div><div><span>Membres</span><i><b style="width:${Math.min(100,members?Math.max(8,members/Math.max(members,products,sales,1)*100):0)}%"></b></i><strong>${members}</strong></div><div><span>Ventes confirmées</span><i><b style="width:${Math.min(100,sales?Math.max(8,Number(stats.confirmed||0)/Math.max(sales,1)*100):0)}%"></b></i><strong>${Number(stats.confirmed||0)}</strong></div></div><p class="founder-v2-chart-note">Visualisation basée sur les compteurs actuellement chargés depuis Supabase.</p></section>
  <section class="founder-v2-section"><div class="founder-v2-heading"><div><small>ADMINISTRATION</small><h2>Gérer BuSAF</h2></div><span>⚙️</span></div>
   <div class="founder-v2-grid">
    ${tile('founderDashboard','📊','Tableau de bord','Activité et statistiques','fv-green')}
    ${tile('founderMarket','🛍️','Marché numérique','Gérer les produits','fv-blue')}
    ${tile('founderPayments','💳','Paiements & ventes','Transactions réelles','fv-orange')}
    ${tile('founderWallet','👛','Portefeuille','Fonds et retraits','fv-purple')}
    ${tile('founderMembers','👥','Tous les membres','Liste des inscrits','fv-teal')}
    ${tile('founderSupport','🛟','Centre d’assistance','Demandes et réponses aux membres','fv-green')}\n    ${tile('trainingCenter','📚','Suivi des formations','Accès au parcours pédagogique','fv-blue')}\n    ${tile('busafAcademy','🎓','Académie BuSAF','Contenus et accompagnement des vendeurs','fv-purple')}
    ${tile('founderDirectInvites','🤝','Mes invités directs','Ton réseau personnel','fv-pink')}
    ${tile('founderFinance','💰','Finances','Suivi financier','fv-gold')}
    ${tile('founderReferral','🌐','Parrainage','Liens entre parrains et membres','fv-pink')}
    ${tile('partner','⭐','Suivi PARTNER','Ventes validées et objectif mensuel','fv-orange')}
    ${tile('commissions','🧾','Commissions','Historique et bénéficiaires','fv-purple')}
    ${tile('founderStocks','📦','Stocks','Suivi des produits','fv-slate')}
    ${tile('founderAnnouncements','📢','Annonces','Communications BuSAF','fv-blue')}
    ${tile('founderSettings','🔧','Paramètres','Configuration du compte','fv-slate')}
   </div>
  </section>
  <div class="founder-v2-footer"><button onclick="setScreen('notifications')">🔔 Notifications</button><button onclick="setScreen('account')">👤 Mon profil</button><button onclick="logout()">🚪 Déconnexion</button></div>
 </div>`;
}

async function refreshFounderHomeStats(){
 const button=document.querySelector('.founder-home-refresh');
 if(button){button.disabled=true;button.textContent='CHARGEMENT DES DONNÉES…';}
 try{await founderLoadStats();if(state.screen==='founder')render();}
 catch(e){console.error('Actualisation tableau fondateur:',e);alert('Les indicateurs ne sont pas disponibles pour le moment.');}
 finally{const current=document.querySelector('.founder-home-refresh');if(current){current.disabled=false;current.textContent='↻ ACTUALISER LES INDICATEURS';}}
}

function founderMarket(){
 if(!isFounder())return memberMarket();
 const all=marketCatalogProducts().filter(p=>String(p.type_produit||'').toLowerCase()==='digital');
 const tiers=[1,2,3].map(t=>{
  const group=all.filter(p=>busafTierForPrice(busafProductPrice(p))===t);
  const cards=group.map(p=>{
   const name=p.nom||'Produit';
   const promotion=busafProductPromotion(p);
   const price=promotion.price;
   const benefit=price*Number(state.benefitRate||40)/100;
   const image=p.image_url?'<img src="'+esc(p.image_url)+'" alt="'+esc(name)+'" onclick="openPhotoLightbox(this.src,this.alt)" style="cursor:zoom-in">':'<div class="emoji">📦</div>';
   return '<div class="founder-product">'+image+'<h3>'+esc(name)+'</h3>'+marketContentBadges(p.id)+'<div class="fprice">'+(promotion.active?'<del>'+money(promotion.original)+'</del> ':'')+money(price)+'</div>'+(promotion.active?'<div class="notice success">Promotion individuelle active</div>':'')+'<div class="notice">Bénéfice membre : <strong>'+money(benefit)+'</strong></div><div class="founder-actions"><button class="btn" onclick="openMarketProductForm(\''+String(p.id)+'\')">✏️ MODIFIER</button><button class="btn red" onclick="deleteMarketProduct(\''+String(p.id)+'\')">🗑️ SUPPRIMER</button></div></div>';
  }).join('');
  return '<section class="busaf-founder-market-group"><header><div><strong>MARCHÉ '+t+' — '+busafTierName(t)+'</strong><small>'+busafTierRange(t)+'</small></div><b>'+group.length+' produit(s)</b></header><div class="founder-product-grid">'+(cards||'<div class="empty">Aucun produit dans ce marché.</div>')+'</div></section>';
 }).join('');
 return page('BUSAF MARKET • Gestion Fondateur','<div class="notice success founder-market-note"><strong>ESPACE FONDATEUR</strong><br>Seul le Fondateur publie et gère les produits numériques. Aucun achat dans cet espace.</div><div class="notice">Le bénéfice vendeur est toujours de 40 % du prix effectivement appliqué : prix normal hors promotion, prix réduit pendant la promotion. Chaque promotion reste individuelle.</div><button class="btn" onclick="openMarketProductForm()">➕ AJOUTER UN PRODUIT</button><button class="btn alt" onclick="setScreen(\'myContents\')">🎬 GÉRER LES VIDÉOS ET PDF</button><button class="btn alt small" onclick="refreshMarketCatalog()">🔄 ACTUALISER</button>'+tiers);
}
async function founderLoadStats(){
 if(!isFounder()||!state.token)return;
 const out={products:0,members:0,sales:0,confirmed:0,pending:0,failed:0,revenue:0};
 // Les trois compteurs partent ensemble : un appel lent ne bloque plus les deux autres.
 const [products,members,sales]=await Promise.all([
  api('/rest/v1/produits?select=id').catch(e=>{console.warn('Founder products stats',e);return null;}),
  api('/rest/v1/profils_busaf?select=id').catch(e=>{console.warn('Founder members stats',e);return null;}),
  api('/rest/v1/ventes?select=id,montant,statut').catch(e=>{console.warn('Founder sales stats',e);return null;})
 ]);
 if(Array.isArray(products))out.products=products.length;
 if(Array.isArray(members))out.members=members.length;
 if(Array.isArray(sales)){out.sales=sales.length;for(const v of sales){const st=String(v.statut||'').toLowerCase();if(st==='confirmee'||st==='validee'){out.confirmed++;out.revenue+=Number(v.montant||0)}else if(st.includes('attente'))out.pending++;else if(st.includes('echec')||st.includes('failed'))out.failed++;}}
 out.loadedAt=Date.now();state.founderStats=out;return out;
}
function founderDashboard(){
 if(!isFounder())return memberHome();
 const s=state.founderStats||{};
 return page('📈 Tableau de bord',`<div class="notice success"><strong>📊 Tableau de bord réel</strong><br>Ces chiffres sont chargés depuis les tables Supabase de BuSAF.</div><div class="statgrid"><div class="stat">Produits<strong>${s.products??'—'}</strong></div><div class="stat">Membres<strong>${s.members??'—'}</strong></div><div class="stat">Ventes<strong>${s.sales??'—'}</strong></div><div class="stat">Confirmées<strong>${s.confirmed??'—'}</strong></div><div class="stat">En attente<strong>${s.pending??'—'}</strong></div><div class="stat">Échecs<strong>${s.failed??'—'}</strong></div><div class="stat" style="grid-column:1/-1">Montant confirmé<strong>${money(s.revenue||0)}</strong></div></div><button class="btn" onclick="refreshFounderData()">🔄 ACTUALISER LES DONNÉES</button><button class="btn alt" onclick="setScreen('founder')">← ESPACE FONDATEUR</button>`);
}
async function refreshFounderData(){openModal('🔄 Actualisation',`<div class="notice">Chargement des données réelles depuis Supabase…</div>`);try{await founderLoadStats();closeModal();render();}catch(e){closeModal();alert('❌ Impossible de charger les données : '+e.message)}}
function countryFlag(country){const flags={"Burkina Faso":"🇧🇫","Bénin":"🇧🇯","Côte d’Ivoire":"🇨🇮","Ghana":"🇬🇭","Guinée":"🇬🇳","Mali":"🇲🇱","Niger":"🇳🇪","Nigeria":"🇳🇬","Sénégal":"🇸🇳","Togo":"🇹🇬","Cameroun":"🇨🇲","Tchad":"🇹🇩","République démocratique du Congo":"🇨🇩","République du Congo":"🇨🇬","Gabon":"🇬🇦","Mauritanie":"🇲🇷","Guinée-Bissau":"🇬🇼","Gambie":"🇬🇲","Liberia":"🇱🇷","Sierra Leone":"🇸🇱","Afrique du Sud":"🇿🇦","Algérie":"🇩🇿","Maroc":"🇲🇦","Tunisie":"🇹🇳","Égypte":"🇪🇬","France":"🇫🇷","Belgique":"🇧🇪","Canada":"🇨🇦","États-Unis":"🇺🇸","Royaume-Uni":"🇬🇧","Allemagne":"🇩🇪","Italie":"🇮🇹","Espagne":"🇪🇸","Arabie saoudite":"🇸🇦","Émirats arabes unis":"🇦🇪","Chine":"🇨🇳","Inde":"🇮🇳"};return flags[String(country||"").trim()]||"🌍";}
function founderMembers(){
 if(!isFounder())return memberHome();
 const rows=state.founderMembers||[];
 const list=(state.founderMembersLoading&&!state.founderMembersLoaded)?`<div class="empty">Chargement automatique des membres…</div>`:state.founderMembersError?`<div class="notice error">Impossible de charger les membres : ${esc(state.founderMembersError)}. Vérifie la connexion puis réessaie.</div>`:rows.length?`<div class="list">${rows.map(m=>`<div class="rule" style="display:flex;align-items:center;gap:14px;padding:12px"><div>${inviteeAvatarHtml(m)}</div><div style="flex:1;min-width:0"><strong style="display:block;font-size:15px;overflow-wrap:anywhere">${esc(m.nom_complet||'Membre sans nom')}</strong><div class="small" style="margin-top:5px;overflow-wrap:anywhere">📱 Téléphone : ${esc(m.telephone||'Non renseigné')}</div><div class="small" style="margin-top:3px;overflow-wrap:anywhere">🎟️ Code : ${esc(m.code_parrain||'Non renseigné')}</div><div class="small" style="margin-top:3px;overflow-wrap:anywhere">🌍 Pays : ${esc(m.pays?countryFlag(m.pays)+" "+m.pays:(m.country?countryFlag(m.country)+" "+m.country:"Non renseigné"))}</div></div></div>`).join('')}</div>`:`<div class="empty">Aucun membre inscrit trouvé.</div>`;
 return page('🌍 Tous les membres inscrits sur BuSAF',`<div class="notice success"><strong>ESPACE RÉSERVÉ AU FONDATEUR</strong><br>Cette liste est différente de « Mes Invités » : elle regroupe tous les profils BuSAF, même ceux qui ne sont pas tes invités directs.</div>${state.founderMembersLoading?'<div class="notice">Chargement des membres...</div>':''}${list}<button class="btn" onclick="refreshFounderMembers()">🔄 ACTUALISER TOUS LES MEMBRES</button><button class="btn alt" onclick="setScreen('founder')">← RETOUR AU CENTRE DE CONTRÔLE</button>`);
}
async function refreshFounderMembers(){
 if(!isFounder()||state.founderMembersLoading)return;
 state.founderMembersLoading=true;state.founderMembersError='';
 try{
  // Charger explicitement les champs nécessaires, avec délai suffisant sur réseau mobile.
  const rows=await api('/rest/v1/profils_busaf?select=id,nom_complet,telephone,Ville,pays,role,parrain_id,code_parrain,photo_url,created_at&order=created_at.desc&limit=100',{method:'GET',timeoutMs:20000});
  if(!Array.isArray(rows))throw new Error('Réponse inattendue du serveur pour la liste des membres.');
  state.founderMembers=rows;
  state.founderMembersLoaded=true;
  state.founderMembersLoadedAt=Date.now();
 }catch(e){
  state.founderMembersError=e.message||'Erreur de chargement';
  console.error('Chargement des membres BuSAF :',e);
 }finally{
  state.founderMembersLoading=false;
  if(state.screen==='founderMembers')render();
 }
}
function founderPayments(){
 if(!isFounder())return memberHome();
 const rows=state.founderPayments||[];
 const list=state.founderPaymentsLoading?`<div class="empty">Chargement automatique des paiements…</div>`:state.founderPaymentsError?`<div class="notice error">${esc(state.founderPaymentsError)}</div>`:rows.length?`<div class="list">${rows.map(v=>`<div class="rule"><strong>${money(v.montant||0)}</strong> — ${esc(v.statut||'—')}<br>Produit : ${esc((state.marketCatalog||[]).find(p=>String(p.id)===String(v.produit_id))?.nom||'Produit BuSAF')}<br>Acheteur : ${esc(v.acheteur_id||'—')}<br>Référence : ${esc(v.reference||'—')}<br><span class="small">${esc(v.created_at||'')}</span></div>`).join('')}</div>`:`<div class="empty">Aucune transaction accessible pour le moment. Appuie sur Actualiser pour réessayer.</div>`;
 return page('💳 Paiements & ventes',`<div class="notice">Transactions chargées automatiquement depuis Supabase. Les transactions en attente ou expirées ne sont pas encore des ventes confirmées.</div><div id="founderPaymentsList">${list}</div><section class="rule"><h3>🧾 Reventes des membres à confirmer</h3><div id="founderResalesList">Chargement des demandes de revente…</div></section><section class="rule"><h3>💸 Retraits des membres à traiter</h3><div id="founderWithdrawalsList">Chargement des demandes de retrait…</div></section><button class="btn alt" onclick="refreshFounderPayments()">🔄 Actualiser</button>`);
}
async function refreshFounderPayments(){
 if(!isFounder()||state.founderPaymentsLoading)return;
 state.founderPaymentsLoading=true;
 state.founderPaymentsError='';
 if(state.screen==='founderPayments')render();
 try{
  await loadMarketCatalog(true).catch(e=>{console.warn('Catalogue produits pour les paiements:',e);return [];});
  const rows=await api('/rest/v1/rpc/busaf_fondateur_lister_ventes',{
   method:'POST',body:'{}',timeoutMs:15000
  });
  state.founderPayments=Array.isArray(rows)?rows:[];
  state.founderPaymentsLoaded=true;

 }catch(e){
  state.founderPaymentsError=e.message||'Erreur de chargement';
  console.error('Chargement paiements BuSAF :',e);
 }finally{
  state.founderPaymentsLoading=false;
  if(state.screen==='founderPayments'){
   render();
   await Promise.all([loadFounderResales(),loadFounderWithdrawals()]);
  }
 }
}
async function loadFounderWithdrawals(){
 const el=document.getElementById('founderWithdrawalsList');
 try{
  const rows=await api('/rest/v1/busaf_retraits?select=id,profil_id,montant,numero_mobile_money,operateur,compte,statut,reference_paiement,mode_verification,created_at&statut=in.(en_attente,approuve)&order=created_at.asc');
  const items=Array.isArray(rows)?rows:[];
  if(!el)return;
  el.innerHTML=items.length?items.map(r=>{
   const status=String(r.statut||'').toLowerCase();
   const actions=status==='en_attente'
    ? '<button class="btn" onclick="processFounderWithdrawal(\''+r.id+'\',\'approuve\')">APPROUVER LA DEMANDE</button> <button class="btn red" onclick="processFounderWithdrawal(\''+r.id+'\',\'refuse\')">REFUSER</button>'
    : '<button class="btn" onclick="processFounderWithdrawal(\''+r.id+'\',\'paye\')">ENREGISTRER LE PAIEMENT EFFECTUÉ</button>';
   return '<div class="rule"><strong>'+money(r.montant)+' FCFA</strong> — '+esc(status.replace(/_/g,' '))+'<br>Compte : '+esc(r.compte||'—')+'<br>Opérateur : '+esc(r.operateur||'—')+' · Numéro : '+esc(r.numero_mobile_money||'—')+'<br><small>Profil : '+esc(r.profil_id||'—')+' · '+esc(r.created_at||'')+'</small>'+(r.reference_paiement?'<br>Référence paiement : '+esc(r.reference_paiement):'')+'<div style="margin-top:8px">'+actions+'</div></div>';
  }).join(''):'<div class="empty">Aucune demande de retrait en attente.</div>';
 }catch(e){if(el)el.innerHTML='<div class="notice error">'+esc(e.message||'Chargement impossible')+'</div>';}
}
async function processFounderWithdrawal(id,nextStatus){
 let payload={statut:nextStatus};
 if(nextStatus==='paye'){
  let ref=window.prompt('Confirme d’abord que le transfert Mobile Money a réellement été effectué. Saisis la référence du transfert :');
  if(ref===null)return;
  ref=ref.trim();
  if(ref.length<4||ref.length>160){alert('Référence de transfert obligatoire : 4 à 160 caractères.');return;}
  if(!confirm('As-tu vérifié le reçu ou l’historique Mobile Money et confirmé que le bénéficiaire a reçu le montant ?'))return;
  payload.reference_paiement=ref;
  payload.mode_verification='manuelle';
 }else if(!confirm(nextStatus==='approuve'?'Approuver cette demande sans déclarer le retrait payé ?':'Refuser cette demande de retrait ?'))return;
 try{
  await api('/rest/v1/busaf_retraits?id=eq.'+encodeURIComponent(id),{method:'PATCH',headers:{'Prefer':'return=representation'},body:JSON.stringify(payload),timeoutMs:15000});
  await loadFounderWithdrawals();
  alert(nextStatus==='paye'?'Retrait marqué payé avec référence enregistrée. Le portefeuille est débité par le déclencheur sécurisé.':nextStatus==='approuve'?'Demande de retrait approuvée. Aucun débit effectué.':'Demande de retrait refusée.');
 }catch(e){alert('Traitement impossible : '+(e.message||'Erreur inconnue'));}
}
async function loadFounderResales(){
 const el=document.getElementById('founderResalesList');
 try{
  const rows=await api('/rest/v1/busaf_reventes?select=id,reference,reference_paiement,vendeur_id,produit_id,quantite,nom_client,moyen_paiement,montant,statut,created_at&statut=eq.en_attente&order=created_at.asc');
  const items=Array.isArray(rows)?rows:[];
  if(el)el.innerHTML=items.length?items.map(r=>{
   const product=(state.marketCatalog||[]).find(p=>String(p.id)===String(r.produit_id));
   return `<div class="rule"><strong>${esc(product?.nom||'Produit BuSAF')}</strong><br>Vendeur : ${esc(r.vendeur_id)}<br>Client : ${esc(r.nom_client)}<br>Quantité : ${Number(r.quantite||0)}<br>Montant : ${money(r.montant)} FCFA<br>Paiement déclaré : ${esc(r.moyen_paiement)}<br>Réf. : ${esc(r.reference)}<br><button class="btn" onclick="processFounderResale('${r.id}',true)">VÉRIFIER ET CONFIRMER</button> <button class="btn red" onclick="processFounderResale('${r.id}',false)">REFUSER</button></div>`;
  }).join(''):'<div class="empty">Aucune revente en attente.</div>';
 }catch(e){if(el)el.innerHTML='<div class="notice error">'+esc(e.message||'Chargement impossible')+'</div>';}
}
async function processFounderResale(id,confirmSale){
 let paymentReference=null;
 if(confirmSale){
  paymentReference=window.prompt('Avant de confirmer, vérifie que le paiement est réellement reçu. Saisis la référence de transaction figurant sur le reçu ou dans l’historique Mobile Money :');
  if(paymentReference===null)return;
  paymentReference=paymentReference.trim();
  if(paymentReference.length<4||paymentReference.length>160){alert('Référence obligatoire : entre 4 et 160 caractères.');return;}
  if(!confirm('As-tu vérifié dans le compte Mobile Money que le montant de cette revente a bien été reçu ?'))return;
 }else if(!confirm('Refuser cette demande de revente ?'))return;
 try{
  const payload={p_revente_id:id,p_confirmer:confirmSale};
  if(confirmSale)payload.p_reference_paiement=paymentReference;
  const result=await api('/rest/v1/rpc/busaf_confirmer_revente',{method:'POST',body:JSON.stringify(payload),timeoutMs:15000});
  await loadFounderResales();
  alert(confirmSale?'Paiement vérifié manuellement et revente confirmée. Référence : '+paymentReference+'. Bénéfice vendeur ('+Number(result?.taux_benefice||40)+' %) : '+money(result?.benefice_vendeur||0)+' FCFA. Commission parrain direct (7 %) : '+money(result?.commission_parrain||0)+' FCFA.':'Demande de revente refusée.');
 }catch(e){alert('Opération impossible : '+(e.message||'Erreur inconnue'));}
}
function founderWallet(){
  if(!isFounder())return memberHome();
  return page("👛 Portefeuille Fondateur",`
   <section class="founder-wallet-hero"><div class="wallet-hero-top"><span>🏛️ TRÉSORERIE BuSAF</span><span class="wallet-live">● SYNCHRONISATION SUPABASE</span></div><small>Solde disponible calculé</small><strong id="fwAvailable">Chargement… <i>FCFA</i></strong><p>Fonds et commissions éligibles au retrait. Aucun dépôt n'est exigé pour le compte fondateur.</p></section>
   <div class="founder-wallet-balances"><div class="stat fund-bucket"><span>🏛️</span>Fonds BuSAF disponibles<strong id="fwFundsAvailable">Chargement…</strong></div><div class="stat commission-bucket"><span>🤝</span>Commissions disponibles<strong id="fwCommissionsAvailable">Chargement…</strong></div><div class="stat"><span>📥</span>Total crédité<strong id="fwCredits">—</strong></div><div class="stat"><span>📤</span>Total débité<strong id="fwDebits">—</strong></div><div class="stat"><span>⏳</span>Retraits en attente<strong id="fwPending">—</strong></div></div>
   <section class="founder-wallet-panel founder-withdraw-panel"><div class="wallet-panel-heading"><span>🟠</span><div><h3>Demander un retrait</h3><p>Transfert vers un compte Mobile Money</p></div></div><div class="founder-withdraw-form"><div><label>Montant (FCFA)</label><input id="fwAmount" type="number" min="1" inputmode="numeric" placeholder="Ex. 5000"></div><div><label>Source des fonds</label><select id="fwAccount"><option value="Fonds BuSAF">Fonds BuSAF</option><option value="Commissions de parrainage">Commissions de parrainage</option></select></div><div><label>Opérateur</label><select id="fwOperator"><option>Orange Money</option><option>Moov Money</option><option>Telecel Money</option><option>Wave</option></select></div><div><label>Numéro Mobile Money</label><input id="fwPhone" type="tel" inputmode="tel" placeholder="Numéro de réception"></div><div class="founder-withdraw-action"><button class="btn" onclick="submitFounderWithdrawal()">ENVOYER LA DEMANDE</button><p class="small">Chaque demande est vérifiée et reste en attente de validation. Aucun paiement automatique.</p></div></div></section>
   <section class="founder-wallet-panel founder-ledger-panel"><div class="wallet-panel-heading"><span>🧾</span><div><h3>Historique des opérations</h3><p>Crédits et débits enregistrés</p></div></div><div id="fwTransactions" class="founder-wallet-list"><div class="empty">Chargement des opérations…</div></div></section>
   <section class="founder-wallet-panel founder-withdrawals-panel"><div class="wallet-panel-heading"><span>📦</span><div><h3>Demandes de retrait</h3><p>Suivi des validations et paiements</p></div></div><div id="fwWithdrawals" class="founder-wallet-list"><div class="empty">Chargement des demandes…</div></div></section>
   <button class="btn alt" onclick="loadFounderWallet()">↻ ACTUALISER LE PORTEFEUILLE</button>
  `);
 }
async function loadFounderWallet(){
  if(!isFounder()||!state.profile?.id)return;
  const id=state.profile.id,fmt=n=>money(Number(n||0)),el=k=>document.getElementById(k);
  const dateFmt=v=>{if(!v)return "Date inconnue";const d=new Date(v);return Number.isNaN(d.getTime())?String(v):d.toLocaleString("fr-FR");};
  try{
   const [txs,withdrawals,funds,commissions]=await Promise.all([
    api('/rest/v1/busaf_transactions_portefeuille?select=id,type_operation,montant,sens,statut,reference_interne,created_at&profil_id=eq.'+encodeURIComponent(id)+'&order=created_at.desc&limit=50',{timeoutMs:15000}),
    api('/rest/v1/busaf_retraits?select=id,montant,numero_mobile_money,operateur,compte,statut,created_at&profil_id=eq.'+encodeURIComponent(id)+'&order=created_at.desc&limit=30',{timeoutMs:15000}),
    api('/rest/v1/rpc/busaf_solde_compte_fondateur',{method:'POST',body:JSON.stringify({p_profil_id:id,p_compte:'Fonds BuSAF'}),timeoutMs:15000}),
    api('/rest/v1/rpc/busaf_solde_compte_fondateur',{method:'POST',body:JSON.stringify({p_profil_id:id,p_compte:'Commissions de parrainage'}),timeoutMs:15000})
   ]);
   const confirmed=(txs||[]).filter(x=>x.statut==='confirmee');
   const credits=confirmed.filter(x=>x.sens==='credit').reduce((s,x)=>s+Number(x.montant||0),0);
   const debits=confirmed.filter(x=>x.sens==='debit').reduce((s,x)=>s+Number(x.montant||0),0);
   const pending=(withdrawals||[]).filter(x=>['en_attente','approuve'].includes(String(x.statut||'').toLowerCase())).reduce((s,x)=>s+Number(x.montant||0),0);
   const fundsAvailable=Number(funds||0),commissionAvailable=Number(commissions||0);
   if(el('fwAvailable'))el('fwAvailable').textContent=fmt(fundsAvailable+commissionAvailable)+' FCFA';
   if(el('fwFundsAvailable'))el('fwFundsAvailable').textContent=fmt(fundsAvailable)+' FCFA';
   if(el('fwCommissionsAvailable'))el('fwCommissionsAvailable').textContent=fmt(commissionAvailable)+' FCFA';
   if(el('fwCredits'))el('fwCredits').textContent=fmt(credits)+' FCFA';
   if(el('fwDebits'))el('fwDebits').textContent=fmt(debits)+' FCFA';
   if(el('fwPending'))el('fwPending').textContent=fmt(pending)+' FCFA';
   if(el('fwTransactions'))el('fwTransactions').innerHTML=(txs||[]).length?(txs||[]).map(x=>'<div class="rule"><strong>'+esc(x.type_operation||'Opération')+'</strong> — '+fmt(x.montant)+' FCFA<br>'+esc(x.sens||'')+' · '+esc(x.statut||'')+'<br><small>'+esc(dateFmt(x.created_at))+' · '+esc(x.reference_interne||'')+'</small></div>').join(''):'<div class="empty">Aucune opération enregistrée.</div>';
   if(el('fwWithdrawals'))el('fwWithdrawals').innerHTML=(withdrawals||[]).length?(withdrawals||[]).map(x=>'<div class="rule"><strong>'+fmt(x.montant)+' FCFA</strong> — '+esc(String(x.statut||'').replace(/_/g,' '))+'<br>'+esc(x.compte||'')+' · '+esc(x.operateur||'')+' · '+esc(x.numero_mobile_money||'')+'<br><small>'+esc(dateFmt(x.created_at))+'</small></div>').join(''):'<div class="empty">Aucune demande de retrait.</div>';
  }catch(e){
   ['fwAvailable','fwFundsAvailable','fwCommissionsAvailable','fwCredits','fwDebits','fwPending'].forEach(k=>{if(el(k))el(k).textContent='Indisponible';});
   if(el('fwTransactions'))el('fwTransactions').innerHTML='<div class="notice warning">Chargement impossible : '+esc(e.message||'erreur Supabase')+'.</div>';
  }
}
async function submitFounderWithdrawal(){
 if(!isFounder()||!state.profile?.id)return;
 const amount=Number(document.getElementById('fwAmount')?.value||0),phone=(document.getElementById('fwPhone')?.value||'').trim(),operator=document.getElementById('fwOperator')?.value||'',account=document.getElementById('fwAccount')?.value||'Fonds BuSAF';
 if(!Number.isInteger(amount)||amount<=0||phone.length<6||phone.length>30){alert('Entre un montant entier positif et un numéro Mobile Money valide.');return;}
 if(!confirm('Envoyer une demande de retrait de '+money(amount)+' FCFA vers '+phone+' ? Le serveur vérifiera le solde disponible.'))return;
 const btn=document.querySelector('.founder-withdraw-action button');if(btn){btn.disabled=true;btn.textContent='VÉRIFICATION DU SOLDE…';}
 try{
  const saved=await api('/rest/v1/rpc/busaf_demander_retrait',{method:'POST',headers:{'Prefer':'return=representation'},body:JSON.stringify({p_montant:amount,p_numero_mobile_money:phone,p_operateur:operator,p_compte:account})});
  const id=typeof saved==='string'?saved:(Array.isArray(saved)?saved[0]:saved?.id);
  if(!id)throw new Error('Le serveur n’a pas confirmé l’enregistrement de la demande.');
  alert('Demande de retrait enregistrée. Référence : '+id+'. Le serveur a vérifié le solde. Aucun paiement n’est envoyé automatiquement.');
  await loadFounderWallet();
 }catch(e){alert('Demande non enregistrée : '+(e.message||'erreur Supabase'));}finally{if(btn){btn.disabled=false;btn.textContent='ENVOYER LA DEMANDE';}}
}

function founderFinance(){if(!isFounder())return memberHome();const s=state.founderStats||{};return page('💰 Finances',`<div class="notice success">Montants calculés à partir des ventes confirmées chargées depuis Supabase.</div><div class="statgrid"><div class="stat">Ventes confirmées<strong>${s.confirmed??'—'}</strong></div><div class="stat">Montant confirmé<strong>${money(s.revenue||0)}</strong></div></div><button class="btn" onclick="refreshFounderData()">🔄 ACTUALISER</button>`);}
function founderStocks(){
 if(!isFounder())return memberHome();
 return page('📦 Stocks du Marché BuSAF',`
  <div class="notice success"><strong>INVENTAIRE NUMÉRIQUE CENTRAL</strong><br>Quantités disponibles dans le dépôt de revente des membres, après confirmation des achats.</div>
  <div class="statgrid founder-stock-kpis"><div class="stat">Lignes de stock<strong id="fStockLines">…</strong></div><div class="stat">Unités disponibles<strong id="fStockAvailable">…</strong></div><div class="stat">Membres concernés<strong id="fStockMembers">…</strong></div><div class="stat">Produits concernés<strong id="fStockProducts">…</strong></div></div>
  <div class="rule"><label for="founderStockSearch">Rechercher un produit ou un propriétaire</label><input id="founderStockSearch" type="search" placeholder="Nom du produit, membre…" oninput="filterFounderStocks()"><label for="founderStockType">Type de produit</label><select id="founderStockType" onchange="filterFounderStocks()"><option value="">Tous les types</option><option value="digital">Numérique</option><option value="physique">Physique</option></select></div>
  <div id="founderStockRows"><div class="empty">Chargement du dépôt de revente réel…</div></div>
  <button class="btn alt" onclick="loadFounderStocks()">↻ ACTUALISER LES STOCKS</button>
  <button class="btn alt" onclick="setScreen('founderPayments')">💳 VOIR LES VENTES ET PAIEMENTS</button>
 `);
}

async function loadFounderStocks(){
 if(!isFounder())return;
 const box=document.getElementById('founderStockRows');if(box)box.innerHTML='<div class="empty">Synchronisation du dépôt numérique…</div>';
 try{
  const [stocks,products,profiles]=await Promise.all([
   api('/rest/v1/busaf_depot_vente?select=id,produit_id,proprietaire_id,quantite,updated_at&order=updated_at.desc&limit=1000',{timeoutMs:18000}),
   api('/rest/v1/produits?select=id,nom,prix,image_url,type_produit&limit=1000',{timeoutMs:18000}),
   api('/rest/v1/profils_busaf?select=id,nom_complet,telephone&limit=1000',{timeoutMs:18000})
  ]);
  if(!Array.isArray(stocks)||!Array.isArray(products)||!Array.isArray(profiles))throw new Error('Réponse incomplète du serveur.');
  // Indexer les références une seule fois : évite de reparcourir jusqu'à 1 000 produits et 1 000 profils pour chaque ligne de stock sur mobile.
  const productById=new Map(products.map(p=>[String(p.id),p]));
  const profileById=new Map(profiles.map(p=>[String(p.id),p]));
  state.founderStockRows=stocks.map(s=>({...s,product:productById.get(String(s.produit_id))||null,owner:profileById.get(String(s.proprietaire_id))||null}));
  const units=stocks.reduce((n,s)=>n+Math.max(0,Number(s.quantite||0)),0);
  const members=new Set(stocks.map(s=>String(s.proprietaire_id))).size;
  const productCount=new Set(stocks.map(s=>String(s.produit_id))).size;
  const put=(id,v)=>{const e=document.getElementById(id);if(e)e.textContent=String(v)};
  put('fStockLines',stocks.length);put('fStockAvailable',units);put('fStockMembers',members);put('fStockProducts',productCount);
  renderFounderStockRows();
 }catch(e){console.error('Dépôt numérique fondateur:',e);if(box)box.innerHTML='<div class="notice error">Dépôt numérique indisponible : '+esc(e.message||'Erreur serveur')+'</div>';}
}

function filterFounderStocks(){renderFounderStockRows();}
function renderFounderStockRows(){
 const box=document.getElementById('founderStockRows');if(!box)return;
 const q=(document.getElementById('founderStockSearch')?.value||'').trim().toLowerCase();
 const type=(document.getElementById('founderStockType')?.value||'').toLowerCase();
 const rows=(state.founderStockRows||[]).filter(s=>{
  const product=s.product?.nom||'Produit non identifié',owner=s.owner?.nom_complet||'Propriétaire non identifié';
  return (!q||(product+' '+owner+' '+(s.owner?.telephone||'')).toLowerCase().includes(q))&&(!type||String(s.product?.type_produit||'').toLowerCase()===type);
 });
 if(!rows.length){box.innerHTML='<div class="empty">Aucun produit disponible dans les dépôts de revente.</div>';return;}
 box.innerHTML='<div class="founder-stock-list">'+rows.map(s=>{
  const qty=Math.max(0,Number(s.quantite||0));
  return '<article class="founder-stock-row"><div class="founder-stock-row-top"><div><strong>'+esc(s.product?.nom||'Produit non identifié')+'</strong><small>'+esc(s.owner?.nom_complet||'Propriétaire non identifié')+' · '+esc(s.product?.type_produit||'Type non précisé')+'</small></div><span class="founder-stock-status is-ok">DISPONIBLE</span></div><div class="founder-stock-numbers"><div><small>Quantité disponible</small><b>'+qty+'</b></div><div><small>Prix de référence</small><b>'+money(s.product?.prix||0)+'</b></div></div><div class="founder-stock-updated">Dernière mise à jour : '+esc(s.updated_at?new Date(s.updated_at).toLocaleString('fr-FR'):'Non renseignée')+'</div></article>';
 }).join('')+'</div>';
}

function founderPlaceholder(title,desc){
 if(!isFounder())return memberHome();
 const key=String(title||'').toLowerCase();
 let body='<div class="notice success"><strong>👑 ESPACE FONDATEUR</strong><br>'+esc(desc||'Gestion BuSAF')+'</div>';
 if(key.includes('parrainage')){
  body+=`<div class="statgrid"><div class="stat">Membres<strong id="frMembers">…</strong></div><div class="stat">Codes parrain<strong id="frCodes">…</strong></div></div><div class="rule"><h3>🤝 Réseau de parrainage</h3><div id="frList">Chargement des membres…</div></div><button class="btn" onclick="loadFounderReferral()">🔄 ACTUALISER</button><button class="btn alt" onclick="setScreen('commissions')">💰 VOIR LES COMMISSIONS</button>`;
 }else if(key.includes('partner')){
  body+=`<div class="rule"><h3>⭐ Suivi PARTNER</h3><p>Objectif BuSAF : 10 ventes validées dans le même mois. Les données ci-dessous affichent le rôle réellement enregistré, sans attribuer automatiquement un statut.</p><div id="fpList">Chargement…</div></div><button class="btn" onclick="loadFounderPartner()">🔄 ACTUALISER</button>`;
 }else if(key.includes('commission')){
  body+=`<div class="statgrid"><div class="stat">Nombre<strong id="fcCount">…</strong></div><div class="stat">Montant total<strong id="fcTotal">…</strong></div></div><div class="rule"><h3>💰 Historique des commissions</h3><div id="fcList">Chargement…</div></div><button class="btn" onclick="loadFounderCommissions()">🔄 ACTUALISER</button>`;
 }else if(key.includes('annonce')){
  body+=`<div class="rule"><h3>📢 Nouvelle annonce</h3><label>Titre</label><input id="faTitle" maxlength="120" placeholder="Titre de l’annonce"><label>Message</label><textarea id="faBody" rows="5" maxlength="3000" placeholder="Message destiné aux membres"></textarea><button class="btn" onclick="publishFounderAnnouncement()">ENREGISTRER L’ANNONCE</button></div><div class="rule"><h3>📚 Annonces récentes</h3><div id="faList">Chargement…</div></div><button class="btn alt" onclick="loadFounderAnnouncements()">🔄 ACTUALISER</button>`;
 }else if(key.includes('paramètre')){
  body+=`<div class="rule"><h3>⚙️ Configuration du compte</h3><p><b>Nom :</b> ${esc(state.profile?.nom_complet||'—')}</p><p><b>Email :</b> ${esc(state.email||'—')}</p><p><b>Rôle :</b> ${esc(state.profile?.role||'—')}</p><p><b>Code :</b> ${esc(state.profile?.code_parrain||'BUSAF-FONDATEUR')}</p><button class="btn" onclick="setScreen('account')">GÉRER MON PROFIL</button></div>`;
 }else if(key.includes('sécurité')){
  body+=`<div class="rule"><h3>🛡️ Sécurité</h3><p>Session : ${state.userId?'Connectée':'Non connectée'}</p><p>Rôle reconnu : ${esc(state.profile?.role||'—')}</p><p>Ne partage jamais ton mot de passe ni les clés privées de paiement.</p><button class="btn" onclick="setScreen('founderSettings')">⚙️ PARAMÈTRES</button></div>`;
 }else{
  body+=`<div class="rule"><h3>📋 Détails de cet espace</h3><p>Compte : ${esc(state.profile?.nom_complet||state.email||'Fondateur')}</p><p>Rôle : ${esc(state.profile?.role||'fondateur')}</p><p>Les informations sont affichées à partir des données disponibles dans BuSAF.</p></div>`;
 }
 body+='<button class="btn alt" onclick="setScreen(\'founder\')">← RETOUR AU CENTRE DE CONTRÔLE</button>';
 return page(title,body);
}
async function loadFounderReferral(){
 const box=document.getElementById('frList');if(box)box.innerHTML='<div class="empty">Chargement du réseau et des liens de parrainage…</div>';
 try{
  const rows=await api('/rest/v1/profils_busaf?select=id,nom_complet,role,code_parrain,parrain_id,created_at&order=created_at.desc&limit=2000',{timeoutMs:18000});
  const byId=new Map(rows.map(x=>[String(x.id),x]));
  const e=id=>document.getElementById(id);
  if(e('frMembers'))e('frMembers').textContent=rows.length;
  if(e('frCodes'))e('frCodes').textContent=rows.filter(x=>x.code_parrain).length;
  if(box)box.innerHTML=rows.length?rows.map(x=>{
   const parent=byId.get(String(x.parrain_id||''));
   return '<article class="rule"><strong>'+esc(x.nom_complet||'Membre')+'</strong><br>Rôle : '+esc(String(x.role||'membre').toUpperCase())+'<br>Code personnel : '+esc(x.code_parrain||'—')+'<br>Parrain direct : '+esc(parent?.nom_complet|| (x.parrain_id?'Profil parrain non accessible':'Aucun parrain rattaché'))+'<br><small>Inscription : '+esc(x.created_at?new Date(x.created_at).toLocaleDateString('fr-FR'):'—')+'</small></article>';
  }).join(''):'<div class="empty">Aucun membre enregistré.</div>';
 }catch(e){if(box)box.innerHTML='<div class="notice warning">Réseau de parrainage indisponible : '+esc(e.message||e)+'</div>';}
}
async function loadFounderPartner(){
 const n=document.getElementById('fpList');if(n)n.innerHTML='<div class="empty">Calcul des ventes validées du mois…</div>';
 try{
  const now=new Date(),start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1)),end=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,1));
  const from=encodeURIComponent(start.toISOString()),to=encodeURIComponent(end.toISOString());
  const [profiles,sales,resales]=await Promise.all([
   api('/rest/v1/profils_busaf?select=id,nom_complet,role,code_parrain,created_at&order=created_at.desc&limit=2000',{timeoutMs:18000}),
   api('/rest/v1/ventes?select=id,vendeur_id,date_vente,statut&date_vente=gte.'+from+'&date_vente=lt.'+to+'&limit=5000',{timeoutMs:18000}),
   api('/rest/v1/busaf_reventes?select=id,vendeur_id,created_at,confirme_le,statut&confirme_le=gte.'+from+'&confirme_le=lt.'+to+'&limit=5000',{timeoutMs:18000})
  ]);
  const confirmed=v=>['confirmee','confirme','validee','valide','payee','paye','success','succeeded'].includes(String(v||'').toLowerCase());
  const counts={};
  (Array.isArray(sales)?sales:[]).filter(v=>confirmed(v.statut)).forEach(v=>{const id=String(v.vendeur_id||'');if(id)counts[id]=(counts[id]||0)+1;});
  (Array.isArray(resales)?resales:[]).filter(v=>confirmed(v.statut)).forEach(v=>{const id=String(v.vendeur_id||'');if(id)counts[id]=(counts[id]||0)+1;});
  const month=now.toLocaleDateString('fr-FR',{month:'long',year:'numeric'});
  if(n)n.innerHTML=profiles.length?profiles.map(p=>{
   const count=counts[String(p.id)]||0,eligible=count>=10,role=String(p.role||'membre').toLowerCase();
   return '<article class="rule"><strong>'+esc(p.nom_complet||'Membre sans nom')+'</strong><br><small>Statut enregistré : '+esc(role.toUpperCase())+' · Code : '+esc(p.code_parrain||'—')+'</small><div style="margin-top:8px"><b>'+count+' / 10 ventes validées</b> <span class="small">('+esc(month)+')</span></div><div style="height:8px;background:#e8edf2;border-radius:99px;overflow:hidden;margin:7px 0"><div style="height:100%;width:'+Math.min(100,count*10)+'%;background:'+(eligible?'#16865b':'#3978bd')+';border-radius:99px"></div></div><span class="small">'+(eligible?(role==='partner'?'Objectif atteint · PARTNER déjà enregistré':'Objectif atteint · éligibilité à vérifier, aucun changement automatique du rôle'):'Encore '+(10-count)+' vente(s) validée(s) pour atteindre le seuil')+'</span></article>';
  }).join(''):'<div class="empty">Aucun membre trouvé.</div>';
 }catch(e){if(n)n.innerHTML='<div class="notice warning">Suivi PARTNER indisponible : '+esc(e.message||e)+'</div>';}
}
async function loadFounderCommissions(){
 const box=document.getElementById('fcList');if(box)box.innerHTML='<div class="empty">Chargement des commissions…</div>';
 try{
  const [rows,profiles]=await Promise.all([
   api('/rest/v1/busaf_commissions?select=id,vente_id,revente_id,beneficiaire_id,type_commission,taux,montant,statut,created_at&order=created_at.desc&limit=1000',{timeoutMs:18000}),
   api('/rest/v1/profils_busaf?select=id,nom_complet&limit=2000',{timeoutMs:18000})
  ]);
  const names=new Map(profiles.map(p=>[String(p.id),p.nom_complet||'Membre']));
  const total=rows.reduce((sum,x)=>sum+Number(x.montant||0),0),e=id=>document.getElementById(id);
  if(e('fcCount'))e('fcCount').textContent=rows.length;
  if(e('fcTotal'))e('fcTotal').textContent=money(total);
  if(box)box.innerHTML=rows.length?rows.map(x=>'<article class="rule"><strong>'+money(x.montant||0)+'</strong><br>Type : '+esc(x.type_commission||'—')+' · Taux : '+esc(x.taux??'—')+' %<br>Statut : '+esc(x.statut||'—')+'<br>Bénéficiaire : '+esc(names.get(String(x.beneficiaire_id))||'Profil non accessible')+'<br><small>'+esc(x.created_at?new Date(x.created_at).toLocaleString('fr-FR'):'')+'</small></article>').join(''):'<div class="empty">Aucune commission enregistrée dans Supabase pour le moment. Aucun montant n’est simulé.</div>';
 }catch(e){if(box)box.innerHTML='<div class="notice warning">Chargement impossible : '+esc(e.message||e)+'</div>';}
}
async function loadFounderAnnouncements(){
 const n=document.getElementById('faList');if(n)n.innerHTML='<div class="empty">Chargement des annonces officielles…</div>';
 try{
  // Ne jamais mélanger les annonces publiques avec les événements privés (ventes, connexions, assistance).
  const rows=await api('/rest/v1/busaf_events?select=id,title,details,created_at&event_type=eq.annonce_fondateur&order=created_at.desc&limit=100',{timeoutMs:15000});
  if(n)n.innerHTML=rows.length?rows.map(x=>{
   const message=typeof x.details==='string'?x.details:(x.details?.message||'');
   return '<article class="rule"><strong>'+esc(x.title||'Annonce BuSAF')+'</strong><p style="white-space:pre-wrap">'+esc(message||'Aucun message')+'</p><small>Publiée le '+esc(new Date(x.created_at).toLocaleString('fr-FR'))+'</small></article>';
  }).join(''):'<div class="empty">Aucune annonce officielle publiée pour le moment.</div>';
 }catch(e){if(n)n.innerHTML='<div class="notice warning">Impossible de charger les annonces : '+esc(e.message||e)+'</div>';}
}
async function publishFounderAnnouncement(){
 const title=(document.getElementById('faTitle')?.value||'').trim(),message=(document.getElementById('faBody')?.value||'').trim();if(!isFounder()||!title||!message){alert('Renseigne le titre et le message.');return;}
 try{await api('/rest/v1/busaf_events',{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify({event_type:'annonce_fondateur',title,details:{message},user_id:state.userId})});alert('Annonce enregistrée si Supabase l’accepte.');await loadFounderAnnouncements();}catch(e){alert('Annonce non enregistrée : '+(e.message||'erreur Supabase'));}
}


async function loadMemberHomeMetrics(){
 const set=(id,value)=>{const e=document.getElementById(id);if(e)e.textContent=String(value)};
 const note=document.getElementById('mhMetricsMessage');
 if(!state.userId||!state.token){
  set('mhPurchases','—');set('mhSales','—');set('mhStock','—');set('mhEarnings','—');set('mhEarningsCard','—');
  if(note)note.textContent='Connexion à votre compte BuSAF en cours…';
  return;
 }
 if(!state.profile?.id){
  if(note)note.textContent='Récupération de votre profil et de vos données…';
  try{await loadProfile();}catch(e){
   console.warn('Profil nécessaire aux indicateurs membre:',e);
   set('mhPurchases','—');set('mhSales','—');set('mhStock','—');set('mhEarnings','Indisponible');set('mhEarningsCard','Indisponible');
   if(note)note.textContent='Impossible de récupérer le profil. Vérifie la connexion puis actualise.';
   return;
  }
 }
 const profileId=state.profile?.id;
 if(!profileId){
  set('mhPurchases','—');set('mhSales','—');set('mhStock','—');set('mhEarnings','Indisponible');set('mhEarningsCard','Indisponible');
  if(note)note.textContent='Profil BuSAF introuvable pour cette session. Tes données sont conservées.';
  return;
 }
 const apply=v=>{
  set('mhPurchases',v.purchases);set('mhSales',v.sales);set('mhStock',v.stock);
  set('mhEarnings',v.gains);set('mhEarningsCard',v.gains);
  const msg=document.getElementById('mhMetricsMessage');if(msg)msg.textContent=v.message;
 };
 const cached=window.__busafHomeMetricsCache;
 if(cached&&cached.profileId===profileId&&Date.now()-cached.at<20000){apply(cached);return;}
 const pending=window.__busafHomeMetricsPromise;
 if(pending&&pending.profileId===profileId){try{const v=await pending.promise;if(v)apply(v);}catch(_){}return;}
 const task=(async()=>{
  const id=encodeURIComponent(profileId);
  const msg=document.getElementById('mhMetricsMessage');if(msg)msg.textContent='Actualisation des données…';
  // Une panne sur une seule table ne doit pas masquer les trois autres indicateurs.
  const requests=[
   api('/rest/v1/ventes?select=id,montant,statut,vendeur_id,acheteur_id&or=(vendeur_id.eq.'+id+',acheteur_id.eq.'+id+')&limit=1000',{timeoutMs:15000}),
   api('/rest/v1/busaf_reventes?select=id,montant,statut,vendeur_id&vendeur_id=eq.'+id+'&limit=1000',{timeoutMs:15000}),
   api('/rest/v1/busaf_depot_vente?select=quantite&proprietaire_id=eq.'+id+'&limit=1000',{timeoutMs:15000}),
   api('/rest/v1/busaf_commissions?select=montant,statut,type_commission&beneficiaire_id=eq.'+id+'&limit=1000',{timeoutMs:15000})
  ];
  const okEarly=s=>['confirmee','confirme','validee','valide','payee','paye','success','succeeded'].includes(String(s||'').toLowerCase());
  const results=await Promise.allSettled(requests.map((request,i)=>request.then(rows=>{
   if(!Array.isArray(rows)||String(state.profile?.id||'')!==String(profileId))return rows;
   if(i===0)set('mhPurchases',rows.filter(x=>String(x.acheteur_id)===String(profileId)&&okEarly(x.statut)).length);
   if(i===2)set('mhStock',rows.reduce((n,x)=>n+Math.max(0,Number(x.quantite||0)),0));
   if(i===3){const gains=money(rows.filter(x=>okEarly(x.statut)).reduce((n,x)=>n+Number(x.montant||0),0));set('mhEarnings',gains);set('mhEarningsCard',gains);}
   return rows;
  })));
  if(String(state.profile?.id||'')!==String(profileId))return null;
  const valid=results.map(r=>r.status==='fulfilled'&&Array.isArray(r.value));
  const rows=results.map((r,i)=>valid[i]?r.value:[]);
  const ok=s=>['confirmee','confirme','validee','valide','payee','paye','success','succeeded'].includes(String(s||'').toLowerCase());
  const purchases=valid[0]?rows[0].filter(x=>String(x.acheteur_id)===String(profileId)&&ok(x.statut)).length:'—';
  const sales=valid[0]&&valid[1]
   ?rows[0].filter(x=>String(x.vendeur_id)===String(profileId)&&ok(x.statut)).length+rows[1].filter(x=>ok(x.statut)).length
   :'—';
  const stock=valid[2]?rows[2].reduce((n,x)=>n+Math.max(0,Number(x.quantite||0)),0):'—';
  const gains=valid[3]?money(rows[3].filter(x=>ok(x.statut)).reduce((n,x)=>n+Number(x.montant||0),0)):'Indisponible';
  const failures=results.filter((r,i)=>!valid[i]).length;
  const value={
   profileId,purchases,sales,stock,gains,
   message:failures===0
    ?'Données confirmées synchronisées depuis Supabase. Les opérations en attente ne sont pas comptées.'
    :'Certaines données sont temporairement indisponibles. Les indicateurs concernés restent non calculés; réessaie après vérification de la connexion.',
   at:Date.now()
  };
  // Ne mettre en cache que les quatre lectures complètes, afin de ne pas conserver un résultat partiel.
  if(failures===0)window.__busafHomeMetricsCache=value;
  else if(window.__busafHomeMetricsCache?.profileId===profileId)window.__busafHomeMetricsCache=null;
  apply(value);return value;
 })();
 window.__busafHomeMetricsPromise={profileId,promise:task};
 try{await task;}
 catch(e){
  console.warn('Activité membre BuSAF:',e);
  const msg=document.getElementById('mhMetricsMessage');if(msg)msg.textContent='Certaines données ne sont pas disponibles : '+(e.message||'erreur de connexion');
  set('mhPurchases','—');set('mhSales','—');set('mhStock','—');set('mhEarnings','Indisponible');set('mhEarningsCard','Indisponible');
 }
 finally{if(window.__busafHomeMetricsPromise?.promise===task)window.__busafHomeMetricsPromise=null;}
}
function busafWorkspaceTheme(scope){const key=scope==='founder'?'busaf_founder_theme':'busaf_member_theme';try{return localStorage.getItem(key)==='dark'?'dark':'light';}catch(e){return 'light';}}
function toggleWorkspaceTheme(scope){const key=scope==='founder'?'busaf_founder_theme':'busaf_member_theme';const next=busafWorkspaceTheme(scope)==='dark'?'light':'dark';try{localStorage.setItem(key,next);}catch(e){}render();}
function memberHome(){
  setTimeout(()=>loadMemberWalletBalance(),0);
 const name=state.profile?.nom_complet||state.email||"Membre";
 const profile=state.profile||{};
 const referral=profile.code_parrain||invitationCode();
 const country=profile.pays||"Pays non renseigné";
 const phone=profile.telephone||"Téléphone non renseigné";
 const tiles=[
  ['money','👛','Portefeuille','Dépôts, retraits et solde','tile-wallet'],
  ['stockMarket','📦','Mes stocks','Produits disponibles à revendre','tile-stock'],
  ['orders','🛍️','Commandes','Achats et ventes effectués','tile-orders'],
  ['profits','💰','Bénéfices','Gains issus de mes ventes','tile-profits'],
  ['commissions','🤝','Commissions','Récompenses de parrainage','tile-commissions'],
  ['partner','⭐','Progression','Objectifs et statut PARTNER','tile-progress'],
  ['invites','👥','Mes invités','Membres invités directement','tile-invites'],
  ['myBoutique','🏪','Ma Boutique','Publier et gérer mes produits physiques','tile-orders'],
  ['myContents','🎬','Mes contenus publiés','Gérer les vidéos et PDF de tes produits','tile-progress'],
  ['myLibrary','📚','Ma bibliothèque','Retrouver les contenus achetés et confirmés','tile-stock'],
  ['account','👤','Mon compte','Profil et sécurité','tile-account'],
  ['favorites','♡','Mes favoris','Produits numériques enregistrés','tile-favorites'],
  ['busafAcademy','🎓','Académie BuSAF','Apprentissage et accompagnement','tile-progress'],
  ['trainingCenter','📚','Formation','Parcours et évaluation initiale','tile-stock'],
  ['certificates','🏅','Mes attestations','Formation et distinctions commerciales','tile-progress'],
  ['contact','📨','Réclamations & aide','Écrire au support et suivre les réponses','tile-orders']
 ];
 return `<div class="member-v2 member-hub">
  <header class="hub-topbar">
   <div class="hub-brand"><span class="hub-brand-mark">B</span><span><b>BuSAF</b><small>BUSINESS AFRICAIN</small></span></div>
   <div class="hub-top-actions">${workspaceNotificationButton("member-v2-bell")}<button class="hub-profile-shortcut" onclick="setScreen('account')" aria-label="Mon compte">👤</button></div>
  </header>
  <section class="hub-welcome">
   <div class="hub-welcome-copy"><span class="hub-eyebrow">VOTRE ESPACE PERSONNEL</span><h1>Bonjour, ${esc(name)} 👋</h1><p>Retrouvez votre activité, vos services et vos informations BuSAF au même endroit.</p>
    <div class="hub-member-meta"><span>${esc(countryFlag(country))} ${esc(country)}</span><i></i><span>📱 ${esc(phone)}</span></div>
   </div>
   <div class="hub-avatar">${profile.photo_url?'<img src="'+esc(profile.photo_url)+'" alt="Photo de profil">':'<span>👤</span>'}</div>
  </section>
  <section class="hub-balance-card">
   <div class="hub-balance-head"><span>👛 COMPTE MARCHÉ</span><span class="hub-balance-status"><i></i> Votre espace financier</span></div>
   <div class="hub-balance-main"><div><small>Solde disponible</small><strong id="memberWalletBalanceHome">${money(state.marketBalance)} <em>FCFA</em></strong></div><button onclick="setScreen('money')">Voir le portefeuille <span>→</span></button></div>
   <div class="hub-balance-actions"><button onclick="setScreen('money')"><b>＋</b> Déposer</button><button onclick="setScreen('money')"><b>↗</b> Retirer</button><button onclick="setScreen('market')"><b>⌕</b> Marché</button></div>
  </section>
  <section class="hub-metrics">
   <div class="hub-section-heading"><div><span class="hub-eyebrow">VUE D’ENSEMBLE</span><h2>Mon activité</h2></div><button onclick="loadMemberHomeMetrics()" aria-label="Actualiser mon activité" title="Actualiser">↻</button></div>
   <div class="hub-metric-grid">
    <article><span class="hub-metric-icon">🛍️</span><small>Achats confirmés</small><b id="mhPurchases">…</b></article>
    <article><span class="hub-metric-icon">💼</span><small>Ventes confirmées</small><b id="mhSales">…</b></article>
    <article><span class="hub-metric-icon">📦</span><small>Stock disponible</small><b id="mhStock">…</b></article>
    <article><span class="hub-metric-icon">💰</span><small>Gains confirmés</small><b id="mhEarnings">…</b></article>
   </div>
   <p id="mhMetricsMessage" class="hub-sync-note">Synchronisation avec votre compte BuSAF…</p>
  </section>
  <section class="hub-services">
   <div class="hub-section-heading"><div><span class="hub-eyebrow">TOUT POUR VOTRE ACTIVITÉ</span><h2>Mes services</h2></div><span class="hub-count">14 SERVICES</span></div>
   <div class="hub-service-grid">${tiles.map(([id,ico,label,desc,cls],index)=>`<button class="hub-service-card ${cls}" onclick="setScreen('${id}')"><span class="hub-service-icon">${ico}</span><span class="hub-service-copy"><b>${label}</b><small>${desc}</small></span><span class="hub-service-arrow">→</span></button>`).join('')}</div>
  </section>
  <section class="hub-earnings">
   <div class="hub-section-heading"><div><span class="hub-eyebrow">SUIVI FINANCIER</span><h2>Mes gains confirmés</h2></div><button class="hub-text-link" onclick="setScreen('profits')">Détails →</button></div>
   <div class="hub-earnings-row"><div><span>Montant validé</span><b id="mhEarningsCard">Chargement…</b><small>Commissions et gains confirmés uniquement</small></div><span class="hub-earnings-symbol">↗</span></div>
   <button class="hub-mini-wallet" onclick="setScreen('money')"><span>👛</span><span><b>Mon portefeuille</b><small id="memberWalletBalanceMini">${money(state.marketBalance)} FCFA</small></span><i>Consulter →</i></button>
  </section>
  <section class="hub-referral">
   <div><span class="hub-eyebrow">DÉVELOPPEZ VOTRE RÉSEAU</span><h2>Votre code de parrainage</h2><p>Invitez de nouveaux membres à découvrir BuSAF.</p><strong>${esc(referral)}</strong></div>
   <button onclick="invite()">📲 Inviter un membre</button>
  </section>
  <section class="hub-goals">
   <div class="hub-section-heading"><div><span class="hub-eyebrow">VOTRE ÉVOLUTION</span><h2>Objectifs & récompenses</h2></div><span>🏆</span></div>
   <div class="hub-goal-item"><div><b>⭐ Statut PARTNER</b><strong id="memberPartnerProgress">Chargement…</strong></div><p id="memberPartnerProgressText">Vérification des ventes confirmées…</p><div class="hub-progress-track"><i id="memberPartnerProgressBar" style="width:0%"></i></div></div>
   <div class="hub-goal-item"><div><b>🏆 Objectif 100 ventes</b><strong id="member100Progress">Chargement…</strong></div><p id="member100ProgressText">Vérification des ventes confirmées…</p><div class="hub-progress-track"><i id="member100ProgressBar" style="width:0%"></i></div></div>
  </section>
 </div>`;
}

function page(title,body,extra=""){
 return `<section class="busaf-workspace-page">
  <div class="busaf-page-heading"><button class="busaf-back" onclick="goBack()" aria-label="Retour">←</button><div><small>BuSAF • ESPACE NUMÉRIQUE</small><h1>${title}</h1></div>${state.userId?workspaceNotificationButton():''}</div>
  <div class="busaf-page-content">${body}${extra}</div>
 </section>`;
}

function togglePasswordVisibility(inputId,button){
 const input=document.getElementById(inputId);
 if(!input)return;
 const show=input.type==="password";
 input.type=show?"text":"password";
 if(button){button.textContent=show?"🙈":"👁️";button.setAttribute("aria-label",show?"Masquer le mot de passe":"Afficher le mot de passe");button.title=show?"Masquer le mot de passe":"Afficher le mot de passe";}
}

function loginPage(){
 return page("🔐 Connexion BuSAF",`
 <form onsubmit="login(event)">
  <label>Adresse e-mail</label>
  <input id="loginEmail" type="email" required autocomplete="email" placeholder="exemple@email.com">
  <label>Mot de passe</label>
  <div class="password-field"><input id="loginPassword" type="password" required autocomplete="current-password" placeholder="Mot de passe"><button class="password-toggle" type="button" onclick="togglePasswordVisibility('loginPassword',this)" aria-label="Afficher le mot de passe" title="Afficher le mot de passe">👁️</button></div>
  <button class="btn" id="loginBtn">SE CONNECTER</button>
 </form>
 <div id="loginMsg" class="notice hidden"></div>
 <button class="btn alt" id="loginForgotBtn" onclick="forgot()">MOT DE PASSE OUBLIÉ ?</button>
 <button class="btn alt" id="loginSignupBtn" onclick="setScreen('signup')">👤 CRÉER MON COMPTE</button>
 `);
}
function signupPage(){
 return page("👤 Créer mon compte BuSAF",`
 <form onsubmit="signup(event)">
  <label>Nom complet</label>
  <input id="regNom" required placeholder="Nom et prénom">
  <label>Adresse e-mail</label>
  <input id="regEmail" type="email" required placeholder="exemple@email.com">
  <label>Téléphone</label>
  <input id="regTel" required placeholder="Numéro de téléphone">
  <label>Pays de résidence</label>
  <select id="regPays" required>
   <option value="">🌍 Sélectionnez votre pays</option>
   <option value="Burkina Faso">🇧🇫 Burkina Faso</option>
   <option value="Bénin">🇧🇯 Bénin</option>
   <option value="Côte d’Ivoire">🇨🇮 Côte d’Ivoire</option>
   <option value="Ghana">🇬🇭 Ghana</option>
   <option value="Guinée">🇬🇳 Guinée</option>
   <option value="Mali">🇲🇱 Mali</option>
   <option value="Niger">🇳🇪 Niger</option>
   <option value="Nigeria">🇳🇬 Nigeria</option>
   <option value="Sénégal">🇸🇳 Sénégal</option>
   <option value="Togo">🇹🇬 Togo</option>
   <option value="Cameroun">🇨🇲 Cameroun</option>
   <option value="Tchad">🇹🇩 Tchad</option>
   <option value="République démocratique du Congo">🇨🇩 République démocratique du Congo</option>
   <option value="République du Congo">🇨🇬 République du Congo</option>
   <option value="Gabon">🇬🇦 Gabon</option>
   <option value="Mauritanie">🇲🇷 Mauritanie</option>
   <option value="Guinée-Bissau">🇬🇼 Guinée-Bissau</option>
   <option value="Gambie">🇬🇲 Gambie</option>
   <option value="Liberia">🇱🇷 Liberia</option>
   <option value="Sierra Leone">🇸🇱 Sierra Leone</option>
   <option value="Afrique du Sud">🇿🇦 Afrique du Sud</option>
   <option value="Algérie">🇩🇿 Algérie</option>
   <option value="Maroc">🇲🇦 Maroc</option>
   <option value="Tunisie">🇹🇳 Tunisie</option>
   <option value="Égypte">🇪🇬 Égypte</option>
   <option value="France">🇫🇷 France</option>
   <option value="Belgique">🇧🇪 Belgique</option>
   <option value="Canada">🇨🇦 Canada</option>
   <option value="États-Unis">🇺🇸 États-Unis</option>
   <option value="Royaume-Uni">🇬🇧 Royaume-Uni</option>
   <option value="Allemagne">🇩🇪 Allemagne</option>
   <option value="Italie">🇮🇹 Italie</option>
   <option value="Espagne">🇪🇸 Espagne</option>
   <option value="Arabie saoudite">🇸🇦 Arabie saoudite</option>
   <option value="Émirats arabes unis">🇦🇪 Émirats arabes unis</option>
   <option value="Chine">🇨🇳 Chine</option>
   <option value="Inde">🇮🇳 Inde</option>
   <option value="Autre pays">🌐 Autre pays</option>
  </select>
  <label>Code d'invitation</label>
  <input id="regCode" required placeholder="Code reçu de votre invitant" value="${esc(localStorage.getItem("busaf_pending_invite")||"")}">
  <label>Mot de passe</label>
  <div class="password-field"><input id="regPassword" type="password" minlength="6" required placeholder="6 caractères minimum"><button class="password-toggle" type="button" onclick="togglePasswordVisibility('regPassword',this)" aria-label="Afficher le mot de passe" title="Afficher le mot de passe">👁️</button></div>
  <button class="btn" id="regBtn">CRÉER MON COMPTE</button>
 </form>
 <div id="regMsg" class="notice hidden"></div>
 <button class="btn alt" onclick="setScreen('login')">J'AI DÉJÀ UN COMPTE → SE CONNECTER</button>
 `);
}

/* =========================
   PAGES PUBLIQUES
   ========================= */
function publicMarket(){
 const all=currentProducts();
 const products=all.filter(p=>busafTierForPrice(busafProductPrice(p))===busafMarketTier);
 const cards=products.map(publicProductView).join('');
 return '<div class="market-page-v2 busaf-market-hub">'+
  '<section class="market-page-v2-head"><small>BUSINESS AFRICAIN • CATALOGUE OFFICIEL</small><h1>BUSAF MARKET</h1><p>Trois marchés numériques. Les produits sont classés automatiquement selon leur prix.</p><div class="market-page-v2-search"><span>🔎</span><input id="marketSearchInput" type="search" placeholder="Rechercher un produit…" oninput="filterMarketCards(this.value)"></div></section>'+
  '<div class="busaf-market-intro"><strong>Marché '+busafMarketTier+' — '+busafTierName(busafMarketTier)+'</strong><span>'+busafTierRange(busafMarketTier)+'</span></div>'+
  busafMarketTierTabs()+
  '<div class="market-page-v2-toolbar"><div><small>BUSAF MARKET • '+busafTierName(busafMarketTier).toUpperCase()+'</small><b>'+products.length+' produit(s)</b></div><button onclick="loadMarketCatalog(true).then(()=>render())">↻ Actualiser</button></div>'+
  '<div class="public-v2-products" id="marketCardsGrid">'+(cards||'<div class="empty">'+(state.marketCatalogLoaded?'Aucun produit dans ce marché pour le moment.':'Chargement du catalogue…')+'</div>')+'</div>'+
  '<div class="market-page-v2-foot">Les commandes et paiements sont traités selon les conditions BuSAF.</div>'+
  '<button class="market-page-v2-join" onclick="setScreen(\'signup\')">Créer mon compte pour commander →</button>'+
 '</div>';
}

function filterMarketCards(value){
 const q=String(value||'').toLocaleLowerCase();
 document.querySelectorAll('#marketCardsGrid .market-v3-card').forEach(card=>{card.style.display=card.innerText.toLocaleLowerCase().includes(q)?'':'none';});
}

function publicProducts(){
 const products=currentProducts();
 return page("📦 Produits",`
<p>Les produits du Marché BuSAF sont présentés comme des produits numériques/business. Ils ne sont pas un stock physique détenu par BuSAF pour livraison personnelle.</p>
<div class="public-products">${products.map(publicProductView).join('')||`<div class="empty" style="grid-column:1/-1">${state.marketCatalogLoaded?"Aucun produit public n'est actuellement publié.":"Chargement des produits…"}</div>`}</div>`);
}
function publicBenefits(){return page("⭐ Avantages",`
<div class="rule"><h3>🛒 BUSAF MARKET</h3><p>Le catalogue numérique est organisé en trois marchés selon le prix : Accessible jusqu’à 50 000 FCFA, Premium de 50 001 à 500 000 FCFA et Prestige au-delà de 500 000 FCFA.</p></div>
<div class="rule"><h3>🔄 BUSAF RESELLER</h3><p>Après confirmation de son achat, le membre retrouve le produit dans BUSAF RESELLER et peut le partager et demander une revente selon les règles BuSAF.</p></div>
<div class="rule"><h3>💰 Bénéfice vendeur</h3><p>Chaque fiche produit indique le montant fixe en FCFA que le membre gagne pour chaque unité revendue et confirmée. Le montant est défini par le Fondateur.</p></div>
<div class="rule"><h3>🤝 Commission du parrain direct</h3><p>Le parrain direct reçoit 7 % selon les règles existantes sur les achats et reventes confirmés. Aucun niveau indirect n'est commissionné.</p></div>
<div class="rule"><h3>⭐ Partner</h3><p>10 ventes validées du Marché BuSAF dans le même mois donnent le statut Partner.</p></div>
<div class="rule"><h3>🏆 100 ventes</h3><p>100 ventes validées donnent 25 000 FCFA par mois pendant 3 mois, selon la règle BuSAF définie.</p></div>`);}
function publicProfits(){return page("💰 Bénéfices",`<div class="rule"><h3>BUSAF RESELLER</h3><p>Chaque produit affiche le bénéfice fixe en FCFA défini par le Fondateur. Ce montant est crédité au membre pour chaque unité revendue et confirmée.</p></div><div class="rule"><h3>🤝 Parrain direct</h3><p>Le parrain direct reçoit 7 % selon les règles BuSAF sur les achats et reventes confirmés de ses invités directs.</p></div><div class="notice">Aucun filleul indirect n’est commissionné. Les anciens produits sans montant individuel conservent provisoirement leur ancien calcul.</div>`);}
function publicEarn(){return page("📈 Comment gagner",`<div class="rule"><h3>1. Acheter</h3><p>Le nouveau membre choisit d'abord un produit déjà acheté et confirmé par son parrain direct. Les invités directs du fondateur peuvent acheter tout produit disponible au Marché. Ensuite, il peut acheter d'autres produits différents.</p></div><div class="rule"><h3>2. Revendre</h3><p>Après achat, il peut revendre le produit directement ou l'ajouter à son Stock BuSAF.</p></div><div class="rule"><h3>3. Bénéfice vendeur</h3><p>Chaque revente validée donne <strong>${Number(state.benefitRate||40)} %</strong> au vendeur.</p></div><div class="rule"><h3>4. Parrainage</h3><p>Le parrain direct reçoit <strong>7 %</strong> après le premier achat confirmé et sur les reventes validées de ses invités directs.</p></div><div class="rule"><h3>5. Progression</h3><p>10 ventes validées dans le même mois → Partner. 100 ventes validées → 25 000 FCFA par mois pendant 3 mois.</p></div>`);}
function boutiquePublicCard(p){
 const img=p.image_url?'<img src="'+esc(p.image_url)+'" alt="'+esc(p.nom||'Produit')+'" loading="lazy">':'<div class="emoji">📦</div>';
 const stock=Number(p.stock??1);
 const contactLabel=state.userId?'Contacter le vendeur':'Connexion requise pour contacter';
 return '<article class="product boutique-product-card">'+img+'<div class="boutique-product-body"><small>'+esc(p.categorie||'Produit physique')+'</small><h3>'+esc(p.nom||'Produit')+'</h3><div class="price">'+money(p.prix)+'</div><p>'+esc(p.description||'')+'</p>'+marketContentBadges(p.id)+'<div class="small">Disponibilité : '+(stock>0?stock+' en stock':'Rupture de stock')+'</div><button class="btn" data-boutique-id="'+esc(String(p.id))+'" onclick="openBoutiqueContact(this.dataset.boutiqueId)" '+(stock<=0?'disabled':'')+'>'+contactLabel+'</button></div></article>';
}
function publicBoutiques(){
 if(!state.boutiqueCatalogLoaded&&!state.boutiqueCatalogLoading)loadBoutiqueCatalog().then(()=>{if(state.screen==='boutiques')render();});
 const products=state.boutiqueCatalog||[];
 return page("🏪 Boutiques physiques",'<div class="rule"><h3>Le commerce physique BuSAF</h3><p>Découvre les produits physiques proposés par les membres. Les achats et remises se font directement avec le vendeur.</p></div><div class="market-page-v2-search"><span>🔎</span><input id="boutiqueSearchInput" type="search" placeholder="Rechercher un produit physique…" oninput="filterBoutiqueCards(this.value)"></div><div class="market-page-v2-toolbar"><div><small>CATALOGUE DES BOUTIQUES</small><b>'+products.length+' produit(s)</b></div><button onclick="loadBoutiqueCatalog(true).then(()=>render())">↻ Actualiser</button></div><div class="productgrid" id="boutiqueCardsGrid">'+(products.length?products.map(boutiquePublicCard).join(''):'<div class="empty">'+(state.boutiqueCatalogLoaded?'Aucun produit physique publié pour le moment.':'Chargement des Boutiques…')+'</div>')+'</div><div class="notice">Les ventes des Boutiques physiques sont indépendantes des bénéfices et commissions du Marché numérique.</div>');
}
function filterBoutiqueCards(value){
 const q=String(value||'').toLocaleLowerCase();
 document.querySelectorAll('#boutiqueCardsGrid .boutique-product-card').forEach(card=>{card.style.display=card.innerText.toLocaleLowerCase().includes(q)?'':'none';});
}
function publicHow(){return page("📖 Fonctionnement",`<div class="rule"><h3>Un Marché numérique</h3><p>Les produits, achats, paiements et ventes sont suivis dans le Marché BuSAF.</p></div><div class="rule"><h3>Un Stock BuSAF</h3><p>Après confirmation du paiement, le produit acheté est ajouté automatiquement au stock du membre. Le stock diminue après validation d’une revente.</p></div><div class="rule"><h3>Un portefeuille Marché</h3><p>Les dépôts, retraits et commissions liés au Marché sont suivis dans le portefeuille BuSAF.</p></div><div class="rule"><h3>Confidentialité</h3><p>Un membre ne doit pas pouvoir consulter les informations privées d’un autre membre.</p></div>`);}
const BUSAF_RULES_DOCUMENT="# Règlement général de BuSAF\n**Version de travail 1.0 — 28 décembre 2026**  \n**Statut : projet de référence à valider avant publication comme conditions contractuelles**\n\nCe document explique les règles de fonctionnement de BuSAF. Il distingue les règles décidées, les règles opérationnelles à vérifier et les fonctions qui ne sont pas encore disponibles. Aucune projection de bénéfice ne constitue une garantie de revenu.\n\n## 1. Objet et périmètre\nBuSAF (Business Africain) est une plateforme qui réunit un marché de produits numériques, des outils de vente et de revente, un système de parrainage, un espace de suivi des opérations et des boutiques de produits physiques. Le Marché numérique et les Boutiques physiques sont deux espaces distincts : les produits physiques ne sont pas des produits du Marché numérique.\n\nLe présent règlement s'applique aux visiteurs, membres, vendeurs, parrains et, pour les opérations de gestion, au fondateur. Les conditions particulières affichées au moment d'une opération doivent être lues avant validation.\n\n## 2. Définitions\n- **Visiteur** : personne qui consulte les pages publiques sans session membre.\n- **Membre** : personne disposant d'un compte BuSAF actif.\n- **Parrain direct** : membre dont le code ou le lien a directement servi à rattacher un nouvel inscrit.\n- **Filleul direct / invité direct** : membre directement rattaché à un parrain.\n- **Produit numérique** : produit dématérialisé proposé dans le Marché numérique BuSAF.\n- **Produit physique** : bien matériel proposé dans une Boutique physique.\n- **Vente confirmée et validée** : opération dont le paiement et le statut ont été effectivement confirmés dans les données de référence BuSAF. Une commande en attente, échouée, expirée, refusée ou annulée n'est pas une vente validée.\n- **Bénéfice vendeur** : part attribuée au vendeur sur une revente numérique éligible et validée.\n- **Commission de parrainage** : part attribuée au parrain direct selon les règles ci-dessous.\n- **Brouillon physique** : fiche de produit physique enregistrée en privé, non visible au catalogue public.\n\n## 3. Visiteurs et accès public\nUn visiteur peut consulter les pages publiques, découvrir les produits numériques, les informations disponibles sur les avantages, le fonctionnement et les conditions. La consultation publique ne donne pas accès aux espaces privés d'un membre, à ses commandes, à ses soldes, à ses commissions ou à ses données personnelles. Un visiteur ne peut pas effectuer un achat réservé aux membres ni publier un produit.\n\n## 4. Inscription, compte et parrainage\n1. L'inscription crée un compte personnel et un profil BuSAF.\n2. Le code ou lien de parrainage utilisé à l'inscription sert à identifier le parrain direct. Le rattachement doit être conservé de manière cohérente.\n3. Chaque membre dispose d'un identifiant/code de parrainage personnel lorsqu'il est généré par la plateforme.\n4. Un membre peut inviter des personnes sans devoir acheter au préalable.\n5. Un membre ne peut pas modifier librement l'attribution d'un parrain après inscription. Toute correction exceptionnelle doit être examinée par l'administration, tracée et ne doit pas servir à détourner des commissions.\n6. Un parrain ne peut réclamer une commission sur un membre qui n'est pas son filleul direct. Aucun niveau indirect n'est rémunéré au titre de la commission de 7 % décrite ici.\n7. Le membre est responsable de l'exactitude des informations fournies et de la confidentialité de ses identifiants.\n\n## 5. Formation initiale obligatoire\nAvant toute activité commerciale (achat destiné à l'activité, revente ou opérations commerciales réservées aux membres), le nouveau membre doit consulter l'Académie / Formation initiale et réussir l'évaluation de cinq questions. La validation de cette formation atteste que le membre a pris connaissance des principes de base de BuSAF ; elle ne garantit aucun résultat commercial. Le statut de formation doit être enregistré et vérifié côté serveur, et non uniquement dans le navigateur.\n\n## 6. Marché numérique : achats\n1. Le Marché BuSAF est réservé aux produits numériques.\n2. Le membre doit lire la description, le prix, le contenu et les conditions propres au produit avant de commander.\n3. Pour son premier achat, le membre choisit un produit déjà acheté et confirmé par son parrain direct. Exception décidée : les invités directs du fondateur peuvent acheter tout produit disponible dans le Marché.\n4. Un membre peut acheter plusieurs produits différents. La règle actuellement affichée prévoit qu'un même membre ne peut acheter qu'une seule fois le même produit ; toute exception ou réachat doit être clairement autorisé par les règles produit et contrôlé par la plateforme.\n5. Une commande n'est considérée comme achetée qu'après confirmation effective du paiement. Une intention de commande, un paiement en attente ou un paiement échoué ne donne pas accès à un produit payant.\n6. Les justificatifs et statuts d'opération doivent être consultables dans l'historique du membre.\n\n## 7. Marché numérique : revente et bénéfice vendeur\n1. Après acquisition confirmée d'un produit numérique, le membre peut le revendre lorsque le produit et son compte sont éligibles.\n2. Le membre peut proposer le produit directement ou utiliser les fonctions de Stock BuSAF disponibles.\n3. Le taux de bénéfice vendeur de référence convenu est de **40 %** du prix de vente éligible. Le montant exact doit être présenté avant la transaction et calculé sur la base de prix définie par BuSAF pour le produit concerné.\n4. Le bénéfice n'est dû qu'après confirmation et validation de la vente correspondante. Une vente en attente, échouée, expirée, refusée ou annulée est exclue.\n5. Le bénéfice vendeur appartient au membre qui réalise la vente selon l'attribution enregistrée. Le parrain ne reçoit pas le bénéfice vendeur à la place du vendeur.\n6. Les règles de cumul, remboursements, litiges, frais éventuels et base exacte de calcul doivent être affichées avant chaque vente ; elles ne doivent pas être inventées après coup.\n\n## 8. Commission du parrain direct — 7 %\n1. Le taux de référence convenu est de **7 %** sur le premier achat confirmé et validé de chaque filleul direct, puis sur les reventes numériques confirmées et validées éligibles réalisées par ce filleul direct.\n2. La commission concerne uniquement le parrain direct enregistré. Aucun parrain indirect ou niveau supérieur ne reçoit cette commission.\n3. La commission est calculée sur la base éligible définie par BuSAF et affichée avant l'opération. Le système doit éviter le double calcul sur une même transaction.\n4. Aucune commission n'est due sur une opération en attente, échouée, expirée, refusée, annulée ou non confirmée.\n5. La commission de parrainage est distincte du bénéfice vendeur de 40 %. Si le parrain réalise lui-même une vente, son bénéfice vendeur éventuel est traité séparément selon les règles de vendeur ; il ne reçoit pas automatiquement le bénéfice du filleul.\n6. Le relevé doit permettre d'identifier l'opération source, le filleul direct, le taux, la base, le montant, le statut et la date.\n7. La formule exacte de base de calcul (prix brut, montant hors frais ou autre base) doit être explicitement validée et affichée dans l'application avant mise en production des paiements.\n\n## 9. Objectif PARTNER — 10 ventes mensuelles\n1. Le seuil est de **10 ventes numériques confirmées et validées pendant un même mois civil**.\n2. Les ventes en attente, échouées, expirées, refusées ou annulées sont exclues.\n3. L'atteinte du seuil ouvre l'éligibilité au statut PARTNER selon les règles de programme.\n4. L'avantage convenu comprend l'accès aux produits numériques éligibles à la revente et une attestation commerciale décorée.\n5. Le compteur mensuel repart sur une nouvelle période civile ; les ventes d'un mois ne sont pas transférées au compteur du mois suivant.\n6. La source de vérité du calcul est l'historique confirmé dans Supabase, pas un compteur local ou une déclaration manuelle.\n\n## 10. Objectif 100 ventes cumulées\n1. Le seuil est de **100 ventes numériques confirmées et validées au total** sur la période de participation du membre.\n2. Les ventes en attente, échouées, expirées, refusées ou annulées sont exclues.\n3. Le membre devient éligible à une attestation de niveau supérieur, plus décorée, avec signature du fondateur selon le programme.\n4. La récompense annoncée dans le programme est de **25 000 FCFA par mois pendant trois mois**, soit 75 000 FCFA au total.\n5. Cette récompense est un avantage prévu par le programme, mais son versement automatique n'est pas confirmé comme opérationnel à la date de cette version. Les modalités de validation, calendrier, conditions de maintien, traitement fiscal et paiement doivent être publiés avant toute promesse de versement.\n6. Le seuil est cumulatif et ne repart pas à zéro à la fin du mois.\n\n## 11. Attestations\nTrois niveaux sont prévus :\n- **Attestation de formation** : après réussite des cinq questions, avant l'activité commerciale.\n- **Attestation commerciale 10 ventes** : après 10 ventes numériques validées dans un même mois civil.\n- **Attestation commerciale 100 ventes** : après 100 ventes numériques validées au total, avec présentation supérieure et signature du fondateur.\n\nUne attestation doit être associée au bon membre, au palier, à la période et aux opérations qui justifient son émission. La plateforme doit empêcher les doubles émissions injustifiées. Les règles d'attestation sont enregistrées dans Supabase ; l'émission et la distribution entièrement automatiques restent à confirmer.\n\n## 12. Formateurs et produits créés\nUne règle actuellement affichée dans l'application prévoit une rémunération de **20 %** au formateur pour chaque vente confirmée d'un produit numérique qu'il a créé et qui est vendu dans le Marché. Cette règle doit être considérée comme **à confirmer** avant application contractuelle : il faut préciser qui est reconnu comme formateur/créateur, la base de calcul, le cumul avec les 40 % vendeur et les 7 % parrain, les cas de remboursement et le calendrier de versement. Aucun cumul ne doit être promis sans règle de répartition validée.\n\n## 13. Boutiques physiques et publication\n1. L'ouverture d'une Boutique physique est gratuite.\n2. Les Boutiques physiques sont distinctes du Marché numérique. Un produit physique n'est pas un produit numérique.\n3. Aucun achat préalable dans le Marché numérique n'est exigé pour créer ou proposer un produit physique.\n4. Le vendeur renseigne des informations exactes : nom, catégorie, prix, stock, description, image et moyen de contact lorsque demandé.\n5. Les frais obligatoires de publication sont fixés à **5 % du prix du produit**. Exemple : pour un prix de 60 000 FCFA, les frais sont de 3 000 FCFA.\n6. À l'enregistrement, la fiche peut être créée comme brouillon privé. Le brouillon n'est pas visible dans le catalogue public et ne constitue pas une publication.\n7. Le produit ne devient public qu'après confirmation réelle du paiement des frais par le prestataire de paiement et validation serveur de la référence et du montant.\n8. Un message de demande de paiement, une capture d'écran ou un statut en attente ne constitue pas une confirmation.\n9. À la date de cette version, YengaPay n'est pas configuré : le paiement des frais de publication et la publication réelle ne sont donc pas disponibles. Les brouillons peuvent être enregistrés mais restent privés.\n10. Le vendeur est responsable de l'exactitude du prix, du stock, de la description, de la disponibilité et de la livraison/remise du produit physique.\n11. Les modalités de règlement entre acheteur et vendeur, les retours, garanties, livraison, litiges et éventuels frais supplémentaires doivent être précisées avant ouverture commerciale complète des ventes physiques.\n12. La règle de 40 % du Marché numérique et la commission de parrainage de 7 % ne s'appliquent pas automatiquement aux ventes physiques.\n\n## 14. Portefeuille, dépôts et retraits\n1. Les soldes affichés doivent correspondre aux opérations enregistrées et validées.\n2. Un dépôt n'est disponible qu'après confirmation effective du prestataire de paiement.\n3. Une demande de retrait n'est pas un retrait payé : elle doit être suivie par statut jusqu'à confirmation du paiement.\n4. Les membres doivent pouvoir consulter l'historique des dépôts, retraits, bénéfices et commissions.\n5. Les fonds et historiques ne doivent pas être modifiés ou supprimés pour corriger un affichage. Toute correction financière doit être traçable.\n6. Les coordonnées Mobile Money doivent être utilisées uniquement pour le traitement autorisé des opérations et protégées.\n7. Les paiements automatiques ne doivent être annoncés comme disponibles que lorsque le prestataire est configuré, testé et que le parcours complet est validé.\n\n## 15. Commandes, annulations et litiges\nChaque commande doit afficher un statut intelligible. Seules les opérations confirmées et validées entrent dans les calculs de ventes, bénéfices, commissions et objectifs. Les règles de remboursement, annulation, contestation, délais de réponse et preuve de livraison doivent être détaillées par type de produit avant lancement complet. Toute correction doit conserver l'historique d'audit.\n\n## 16. Obligations et comportements interdits\nSont notamment interdits :\n- falsifier un paiement, une vente, une commande, un stock ou un justificatif ;\n- créer des comptes ou opérations fictifs pour atteindre artificiellement un objectif ;\n- contourner l'attribution du parrain ou détourner les commissions ;\n- accéder aux données privées d'un autre membre ou tenter de contourner les contrôles d'accès ;\n- publier un produit illégal, trompeur, contrefait ou dont le membre ne détient pas le droit de commercialisation ;\n- fournir des informations mensongères sur le produit, le prix, le stock ou les gains ;\n- utiliser BuSAF pour harceler, frauder ou tromper d'autres utilisateurs.\n\nLes mesures applicables en cas d'abus (avertissement, suspension, blocage d'opération ou fermeture) doivent respecter une procédure de vérification, de notification et de contestation définie par l'administration.\n\n## 17. Confidentialité et sécurité\nChaque membre ne peut consulter que ses propres données privées et les informations explicitement rendues publiques. Les mots de passe, jetons, coordonnées financières et informations sensibles ne doivent pas être partagés. BuSAF doit appliquer les contrôles d'accès et politiques de sécurité adaptés ; aucune règle commerciale ne justifie de désactiver la sécurité des données.\n\n## 18. Transparence et absence de garantie de revenu\nLes pourcentages, objectifs et récompenses décrivent le programme BuSAF et ne garantissent ni ventes, ni clients, ni bénéfices, ni revenus réguliers. Les résultats dépendent notamment de l'activité réelle, de la demande, des paiements confirmés, de l'éligibilité des produits et des conditions du programme. Un membre ne doit pas acheter uniquement sur la base d'une promesse de revenu garanti.\n\n## 19. État fonctionnel au 28 décembre 2026\n- Formation initiale et règles d'attestation : règles enregistrées ; automatisation complète des attestations à vérifier.\n- Marché numérique, revente et commissions : règles de programme définies ; vérifier le calcul et le versement de bout en bout avant lancement.\n- Objectifs 10 et 100 ventes : seuils définis ; récompense de 25 000 FCFA pendant trois mois non confirmée comme versement automatique.\n- Boutique physique : création de brouillon privé et calcul de 5 % opérationnels ; publication réelle bloquée tant que YengaPay n'est pas configuré et testé.\n- Dépôts et retraits : ne pas les présenter comme automatiques sans validation complète du prestataire.\n- Formateur 20 % : règle affichée dans le code, mais base et cumul à confirmer.\n\n## 20. Points à valider avant publication contractuelle\nLes éléments suivants doivent être décidés et affichés clairement avant de présenter ce document comme conditions définitives :\n1. Base exacte de calcul des 40 %, 7 % et 20 %, et ordre de répartition si plusieurs bénéficiaires sont éligibles.\n2. Confirmation ou modification de la rémunération formateur de 20 %.\n3. Modalités précises de versement de la récompense 100 ventes (conditions, dates, vérifications et traitement des annulations).\n4. Règles de remboursement, livraison, garantie et litiges pour produits numériques et physiques.\n5. Conditions de suspension, clôture de compte et procédure de recours.\n6. Identité juridique de l'exploitant, coordonnées officielles de contact et droit applicable, à compléter après vérification.\n7. Date d'entrée en vigueur et mécanisme de notification en cas de modification du règlement.\n\n**Important :** ce texte est une base de travail détaillée, pas un avis juridique ni une garantie de disponibilité de toutes les fonctionnalités. Les règles commerciales doivent être vérifiées avec les fonctions réellement déployées avant acceptation par les membres.\n";
function renderBusafRulesDocument(){
 const lines=BUSAF_RULES_DOCUMENT.split(/\r?\n/);
 let html='',listOpen=false,sectionOpen=false;
 const esc=value=>String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
 const closeList=()=>{if(listOpen){html+='</ul>';listOpen=false;}};
 const closeSection=()=>{closeList();if(sectionOpen){html+='</section>';sectionOpen=false;}};
 for(const raw of lines){
  const line=raw.trim();
  if(!line){closeList();continue;}
  if(line.startsWith('# ')){closeSection();html+='<h2 class="rules-main-title">'+esc(line.slice(2))+'</h2>';continue;}
  if(line.startsWith('## ')){closeSection();html+='<section class="rule rules-article"><h3>'+esc(line.slice(3))+'</h3>';sectionOpen=true;continue;}
  if(/^[-*] /.test(line)){if(!listOpen){html+='<ul class="rules-list">';listOpen=true;}html+='<li>'+esc(line.slice(2)).replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')+'</li>';continue;}
  closeList();
  if(line.startsWith('**')&&line.endsWith('**')){html+='<p><strong>'+esc(line.slice(2,-2))+'</strong></p>';continue;}
  html+='<p>'+esc(line).replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')+'</p>';
 }
 closeSection();
 return html;
}
function publicRules(){
 const acknowledged=localStorage.getItem('busaf_rules_ack')==='1';
 return page("📜 Règlement général & conditions",`<div class="notice"><strong>Règlement général BuSAF — Version 1.0</strong><p>Document détaillé : droits, obligations, achats, ventes, commissions, objectifs, boutiques physiques et sécurité.</p><p><b>Important :</b> certaines modalités et fonctions de paiement restent à valider ou à activer. Consulte notamment l’article 20 avant de considérer ces conditions comme définitives.</p></div><div class="rules-document">${renderBusafRulesDocument()}</div><div class="rule rules-ack-panel"><h3>Confirmation de lecture</h3><p>En cochant cette case, tu confirmes avoir consulté le règlement général. Cette confirmation de lecture ne remplace pas l'acceptation des conditions contractuelles définitives lorsqu'elles seront publiées.</p><label style="display:flex;gap:10px;align-items:flex-start"><input type="checkbox" id="busafRulesRead" ${acknowledged?'checked':''}> J'ai lu le règlement général BuSAF.</label><button class="btn" onclick="ackRules()">CONFIRMER MA LECTURE</button></div><button class="btn alt" onclick="setScreen('public')">RETOUR</button>`);
}
async function ackRules(){
 const checkbox=document.getElementById('busafRulesRead');
 if(!checkbox?.checked){alert('Coche la case après avoir lu le règlement.');return;}
 if(!state.userId||!state.token){
  openModal('Connexion requise',`<div class="notice">Connecte-toi à ton compte BuSAF pour enregistrer ta confirmation de lecture dans Supabase.</div><button class="btn" onclick="closeModal();setScreen('login')">SE CONNECTER</button>`);
  return;
 }
 const button=checkbox.closest('.rules-ack-panel')?.querySelector('button');
 if(button){button.disabled=true;button.textContent='ENREGISTREMENT…';}
 try{
  const result=await api('/rest/v1/rpc/busaf_confirmer_lecture_reglement',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',timeoutMs:15000});
  if(!Array.isArray(result)||!result[0]?.reglement_version)throw new Error('Supabase n’a pas confirmé l’enregistrement.');
  localStorage.setItem('busaf_rules_ack','1');
  openModal('Confirmation enregistrée',`<div class="notice success">Ta lecture du règlement BuSAF version ${esc(result[0].reglement_version)} a été enregistrée dans Supabase avec la date et l’heure. Il s’agit d’une confirmation de lecture, pas d’une acceptation contractuelle définitive.</div><button class="btn" onclick="closeModal()">OK</button>`);
 }catch(e){
  if(button){button.disabled=false;button.textContent='CONFIRMER MA LECTURE';}
  alert('La confirmation n’a pas été enregistrée dans Supabase. '+(e?.message||'Vérifie ta connexion puis réessaie.'));
  console.error('Confirmation de lecture du règlement:',e);
 }
}
function publicPrivacy(){return page("🔒 Confidentialité",`<div class="rule"><h3>Données personnelles</h3><p>Chaque membre doit rester limité à ses propres informations privées selon les règles d'accès de la plateforme.</p></div><div class="rule"><h3>Opérations</h3><p>Les informations privées, soldes, commissions et opérations d'un autre membre ne doivent pas être exposés.</p></div>`);}
function publicHelp(){return page("❓ Aide",`<div class="rule"><h3>👤 Inscription et connexion</h3><p>Découvre BuSAF avant de créer ton compte.</p><button class="btn" onclick="setScreen('signup')">CRÉER MON COMPTE</button><button class="btn alt" onclick="setScreen('login')">SE CONNECTER</button></div><div class="rule"><h3>🛒 Marché</h3><p>Consulte produits, bénéfices, règles et fonctionnement.</p><button class="btn alt" onclick="setScreen('login')">SE CONNECTER</button></div><div class="rule"><h3>📜 Règles</h3><button class="btn alt" onclick="setScreen('rules')">LIRE LES RÈGLES</button></div><div class="rule"><h3>📞 Assistance</h3><button class="btn" onclick="setScreen('contact')">CONTACT</button></div>`);}

function publicContact(){return page('📞 Contact',`<div class="contact-hero"><div class="contact-hero-icon">📞</div><div><h3>Centre de contact BuSAF</h3><p>Besoin d’aide concernant ton compte, le Marché, un achat, une commission ou un paiement ? Envoie une demande claire pour que l’équipe puisse l’examiner.</p></div></div><div class="contact-topic-grid"><div class="contact-topic"><span>👤</span><b>Compte & connexion</b><small>Inscription, connexion ou profil</small></div><div class="contact-topic"><span>🛒</span><b>Marché & achats</b><small>Produit, commande ou achat</small></div><div class="contact-topic"><span>💳</span><b>Paiement</b><small>Dépôt, retrait ou paiement</small></div><div class="contact-topic"><span>🤝</span><b>Commissions</b><small>Parrainage et bénéfices</small></div></div><div class="contact-steps"><h3>📋 Comment demander de l’aide ?</h3><p><b>1.</b> Choisis le sujet de ta demande.</p><p><b>2.</b> Explique le problème avec les détails utiles, sans communiquer ton mot de passe.</p><p><b>3.</b> Envoie la demande. Un message confirmera si elle a été enregistrée.</p></div><div class="contact-send-panel"><h3>✉️ Écrire à BuSAF</h3><p>Les demandes suivies dans le centre de contact nécessitent une connexion à ton compte.</p><button class="btn contact-main-btn" onclick="openContactModal()">📞 CONTACTER BuSAF</button><button class="btn alt" onclick="setScreen('help')">❓ CONSULTER L’AIDE</button></div>`);}
function openContactModal(){openModal('📞 Demande de contact',`<label>Sujet de la demande</label><select id="contactSujet"><option value="Compte et connexion">👤 Compte et connexion</option><option value="Marché et achats">🛒 Marché et achats</option><option value="Paiement, dépôt ou retrait">💳 Paiement, dépôt ou retrait</option><option value="Ventes et commandes">📦 Ventes et commandes</option><option value="Parrainage et commissions">🤝 Parrainage et commissions</option><option value="Problème technique">🛠️ Problème technique</option><option value="Autre demande">💬 Autre demande</option></select><label>Objet précis</label><input id="contactObjet" maxlength="120" placeholder="Résume le problème en quelques mots"><label>Message détaillé</label><textarea id="contactMsg" maxlength="3000" rows="5" placeholder="Explique ce qui s’est passé, l’espace concerné et le résultat attendu. N’écris jamais ton mot de passe."></textarea><div class="notice">🔒 N’envoie jamais ton mot de passe ni tes codes de sécurité.</div><button class="btn" id="sendContactBtn" onclick="sendContactRequest()">ENVOYER LA DEMANDE</button><button class="btn alt" onclick="closeModal()">ANNULER</button>`);}
async function sendContactRequest(){const sujet=(document.getElementById('contactSujet')?.value||'Autre demande').trim();const objet=(document.getElementById('contactObjet')?.value||'').trim();const message=(document.getElementById('contactMsg')?.value||'').trim();if(!objet||!message){alert('Choisis un objet et écris ton message avant l’envoi.');return;}if(!state.userId||!state.profile?.id){alert('Connecte-toi à ton compte BuSAF pour envoyer une demande suivie par le centre de contact.');closeModal();setScreen('login');return;}const btn=document.getElementById('sendContactBtn');if(btn){btn.disabled=true;btn.textContent='ENVOI EN COURS…';}try{await api('/rest/v1/busaf_contact_requests',{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify({profil_id:state.profile.id,nom:state.profile.nom_complet||'',email:state.email||'',objet:'['+sujet+'] '+objet,message:message,statut:'nouvelle'})});closeModal();alert('Demande enregistrée dans le centre de contact BuSAF.');}catch(e){if(btn){btn.disabled=false;btn.textContent='ENVOYER LA DEMANDE';}alert('Échec : la demande n’a pas été enregistrée. Vérifie ta connexion et réessaie.');console.error('Erreur demande contact BuSAF:',e);}}

async function loadSupportRequests(founder){
 if(!founder){
  // Le suivi membre est résolu côté serveur avec auth.uid() :
  // aucune dépendance à state.profile ni à un identifiant fourni par le navigateur.
  const rows=await api('/rest/v1/rpc/busaf_mes_demandes_support',{method:'POST',body:'{}',timeoutMs:20000});
  state.supportRequests=Array.isArray(rows)?rows:[];
  state.memberSupportLoaded=true;
  return;
 }
 const rows=await api('/rest/v1/busaf_contact_requests?select=id,profil_id,nom,email,objet,message,statut,created_at,reponse,repondu_le&order=created_at.desc&limit=200');
 state.supportRequests=Array.isArray(rows)?rows:[];
 state.founderSupportLoaded=true;
 const ids=[...new Set(state.supportRequests.map(x=>x.profil_id).filter(Boolean))];
 state.supportProfiles={};
 if(ids.length){
  const ps=await api('/rest/v1/profils_busaf?id=in.('+ids.map(encodeURIComponent).join(',')+')&select=id,user_id,nom_complet');
  (ps||[]).forEach(p=>state.supportProfiles[p.id]=p);
 }
}
function supportStatus(v){return v==='resolue'?'Résolue':v==='en_cours'?'En cours':'Nouvelle';}
function founderSupport(){
 const rows=state.supportRequests||[];
 let html='<div class="rule"><h3>Demandes reçues</h3><p>Lis les messages, réponds aux membres et suis leur traitement.</p><button class="btn alt" onclick="refreshFounderSupport()">↻ ACTUALISER</button></div>';
 if(!rows.length)html+='<div class="rule">Aucune demande reçue pour le moment.</div>';
 rows.forEach(r=>{const p=(state.supportProfiles||{})[r.profil_id]||{};html+='<article class="rule" style="margin-top:12px"><b>'+esc(p.nom_complet||r.nom||'Membre BuSAF')+'</b><p><small>'+esc(r.email||'')+' · '+new Date(r.created_at).toLocaleString('fr-FR')+' · '+supportStatus(r.statut)+'</small></p><h3>'+esc(r.objet)+'</h3><p style="white-space:pre-wrap">'+esc(r.message)+'</p>'+(r.reponse?'<div class="notice success"><b>Réponse :</b><p>'+esc(r.reponse)+'</p></div>':'')+'<button class="btn" onclick="openSupportReply(\''+r.id+'\')">✉️ RÉPONDRE / TRAITER</button></article>';});
 return page('🛟 Centre d’assistance',html);
}
async function refreshFounderSupport(){try{await loadSupportRequests(true);render();}catch(e){alert('Chargement impossible : '+(e.message||e));}}
function openSupportReply(id){
 const r=(state.supportRequests||[]).find(x=>String(x.id)===String(id));if(!r)return;
 openModal('✉️ Répondre au membre','<p><b>'+esc(r.nom||'Membre')+'</b> — '+esc(r.objet)+'</p><div class="rule"><p>'+esc(r.message)+'</p></div><label>Réponse</label><textarea id="supportReplyText" rows="5" maxlength="3000">'+esc(r.reponse||'')+'</textarea><label>Statut</label><select id="supportReplyStatus"><option value="nouvelle">Nouvelle</option><option value="en_cours">En cours</option><option value="resolue">Résolue</option></select><button class="btn" onclick="saveSupportReply(\''+r.id+'\')">ENREGISTRER</button><button class="btn alt" onclick="closeModal()">ANNULER</button>');
 document.getElementById('supportReplyStatus').value=r.statut||'nouvelle';
}
async function saveSupportReply(id){
 const reponse=(document.getElementById('supportReplyText')?.value||'').trim(),statut=document.getElementById('supportReplyStatus')?.value||'en_cours';
 if(!reponse){alert('Écris une réponse avant de continuer.');return;}
 try{await api('/rest/v1/busaf_contact_requests?id=eq.'+encodeURIComponent(id),{method:'PATCH',headers:{'Prefer':'return=minimal'},body:JSON.stringify({reponse,statut,repondu_par:state.userId,repondu_le:new Date().toISOString(),updated_at:new Date().toISOString()})});const req=(state.supportRequests||[]).find(x=>String(x.id)===String(id));const target=(state.supportProfiles||{})[req?.profil_id]?.user_id;if(target){try{await api('/rest/v1/busaf_events',{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify({event_type:'assistance_reponse',title:'📨 Le fondateur a répondu à ta demande',details:{request_id:id,objet:req?.objet||''},user_id:target})});}catch(notifyError){console.warn('Notification assistance non envoyée:',notifyError);}}closeModal();await refreshFounderSupport();alert('Réponse enregistrée. Le membre peut la consulter dans son suivi.');}
 catch(e){alert('Échec de la réponse : '+(e.message||e));}
}

/* Académie et formation BuSAF — parcours pédagogique initial */
const BUSAF_TRAINING_QUESTIONS=[
 {q:"Quel est le premier réflexe avant de proposer un produit numérique ?",a:["Lire sa fiche et vérifier son contenu","Promettre un résultat garanti","Fixer un prix soi-même"],correct:0},
 {q:"Quand une commande est-elle considérée comme confirmée ?",a:["Dès que le client clique","Après confirmation effective du paiement","Quand le vendeur partage le lien"],correct:1},
 {q:"Où consulter l'état d'un achat ?",a:["Dans Mes commandes","Dans les annonces","Dans les favoris"],correct:0},
 {q:"Que doit faire un vendeur avant de partager un produit ?",a:["Vérifier les informations et les conditions","Inventer des avis clients","Garantir un bénéfice"],correct:0},
 {q:"Que faire en cas de problème sur une commande ou un paiement ?",a:["Envoyer une réclamation détaillée au support","Partager son mot de passe","Créer une deuxième commande"],correct:0}
];
function busafAcademy(){
 return page('🎓 Académie BuSAF',`
 <div class="busaf-academy-page">
 <section class="rule academy-intro"><span class="academy-kicker">ACADÉMIE NUMÉRIQUE</span><h3>Apprendre à utiliser BuSAF et développer une activité numérique</h3><p>L’Académie rassemble les repères pratiques pour comprendre le marché, préparer une vente et suivre ses opérations. Avance étape par étape et consulte les informations officielles avant chaque transaction.</p></section>
 <section class="rule academy-learning"><h3>📘 Parcours d’apprentissage</h3><article><b>1. Découvrir le marché</b><p>Comprendre les fiches produits numériques, les prix et les conditions de partage.</p></article><article><b>2. Comprendre les ventes</b><p>Faire la différence entre une commande en attente et un paiement confirmé.</p></article><article><b>3. Suivre son activité</b><p>Consulter les commandes, stocks, bénéfices et commissions dans les rubriques dédiées.</p></article><article><b>4. Agir avec prudence</b><p>Ne jamais promettre de gains garantis et ne jamais communiquer ses codes secrets.</p></article></section>
 <section class="rule academy-evaluation"><h3>📝 Évaluation de formation</h3><p>Réponds aux cinq questions de validation pour vérifier que tu as compris les bases.</p><button class="btn" onclick="setScreen('trainingCenter')">COMMENCER LA FORMATION →</button></section>
 <section class="rule academy-help"><h3>🛟 Besoin d’accompagnement ?</h3><button class="btn alt" onclick="setScreen('contact')">📨 Faire une réclamation ou demander de l’aide</button></section>
 </div>`);
}
function trainingCenter(){
 let html='<div class="busaf-training-page"><section class="busaf-training-intro"><span class="busaf-training-kicker">PARCOURS D’APPRENTISSAGE</span><h2>Formation initiale — les bases de BuSAF</h2><p>Lis chaque question et sélectionne une seule réponse. Les cinq réponses sont nécessaires pour valider l’évaluation.</p></section>';
 BUSAF_TRAINING_QUESTIONS.forEach((q,i)=>{html+='<section class="busaf-training-question"><div class="busaf-training-number">QUESTION '+(i+1)+' / 5</div><h3>'+esc(q.q)+'</h3><div class="busaf-training-answers">'+q.a.map((a,j)=>'<label class="busaf-training-answer"><input type="radio" name="busafTraining'+i+'" value="'+j+'"><span>'+esc(a)+'</span></label>').join('')+'</div></section>';});
 html+='<div class="busaf-training-actions"><button class="btn" onclick="submitBusafTraining()">VALIDER MES RÉPONSES</button><button class="btn alt" onclick="setScreen(\'busafAcademy\')">← RETOUR À L’ACADÉMIE</button></div></div>';
 return page('📚 Formation BuSAF',html);
}


/* ===== Formation initiale et attestations BuSAF ===== */
async function loadBusafFormationProgress(force=false){
 if(!state.userId||!state.token)return null;
 const c=state.busafFormationProgress;if(!force&&c&&c.userId===state.userId&&Date.now()-c.loadedAt<30000)return c;
 const data=await busafCertificateFunction('valider-formation-busaf',{action:'get_status'});
 const modules=Array.isArray(data?.modules_valides)?data.modules_valides.map(Number):[];
 const row=modules.length?{user_id:state.userId,modules_valides:modules,certificate_path:data.certificate_path||null,certificate_ref:data.attestation_ref||null,certificate_created_at:data.certificate_created_at||null}:null;
 state.busafFormationProgress=row?Object.assign({},row,{userId:state.userId,loadedAt:Date.now()}):null;return state.busafFormationProgress;
}
function busafFormationIsValid(r=state.busafFormationProgress){return !!(r&&Array.isArray(r.modules_valides)&&[0,1,2,3,4].every(n=>r.modules_valides.map(Number).includes(n))&&String(r.certificate_path||'').trim());}
async function busafRequireTraining(){
 try{if(busafFormationIsValid(await loadBusafFormationProgress(true)))return true;}catch(e){console.warn('Formation BuSAF:',e);}
 openModal('Formation obligatoire','<div class="notice warning">Termine l’Académie BuSAF et réussis les cinq questions avant de commencer les achats, le partage commercial ou les reventes.</div><button class="btn" onclick="closeModal();setScreen(\'busafAcademy\')">OUVRIR L’ACADÉMIE</button><button class="btn alt" onclick="closeModal();setScreen(\'trainingCenter\')">PASSER L’ÉVALUATION</button>');return false;
}
function busafCertificateHtml(kind,d){
 d=d||{};const n=esc(state.profile?.nom_complet||state.email||'Membre BuSAF'),is100=kind==='100_cumulees';
 const title=kind==='FORMATION'?'ATTESTATION DE FORMATION':(is100?'ATTESTATION D’EXCELLENCE COMMERCIALE':'ATTESTATION DE PERFORMANCE COMMERCIALE');
 const body=kind==='FORMATION'?'a suivi le parcours de l’Académie BuSAF et réussi les cinq questions de validation.':(is100?'a atteint 100 ventes de produits numériques confirmées et validées sur BuSAF.':'a réalisé au moins 10 ventes de produits numériques confirmées et validées pendant le mois '+esc(d.periode||'')+'.');
 return '<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title><style>*{box-sizing:border-box}body{margin:0;padding:28px;background:#f1eee8;color:#40352c;font-family:Georgia,serif}.sheet{max-width:900px;min-height:620px;margin:auto;padding:42px;border:9px double #8d7150;background:linear-gradient(145deg,#fffdf8,#f7f1e6);text-align:center}.brand{font:800 13px Arial;letter-spacing:5px;color:#70573e}.mark{width:62px;height:62px;border:2px solid #9b7a4f;border-radius:50%;margin:12px auto;display:grid;place-items:center;font:900 28px Arial;color:#70573e}.eyebrow{font:700 11px Arial;letter-spacing:3px;color:#98784f;margin-top:24px}.title{font-size:clamp(25px,5vw,42px);color:#493728;margin:12px 0}.line{width:110px;height:2px;background:#a8895f;margin:20px auto}.person{font-size:30px;font-weight:bold;color:#59432f;margin:22px}.statement{max-width:650px;margin:auto;font-size:18px;line-height:1.8}.badge{display:inline-block;margin:24px;padding:10px 22px;border:1px solid #a98a61;color:#6e5439;font:800 11px Arial;letter-spacing:2px}.bottom{display:flex;justify-content:space-between;gap:25px;margin-top:38px;text-align:left;font:12px Arial;color:#6c5b49}.sign{text-align:center;min-width:220px;border-top:1px solid #a98a61;padding-top:9px}@media(max-width:600px){body{padding:8px}.sheet{padding:30px 18px}.bottom{flex-direction:column;align-items:center}.person{font-size:24px}}@media print{button{display:none}body{padding:0;background:white}}</style><body><main class="sheet"><div class="brand">BUSINESS AFRICAIN</div><div class="mark">B</div><div class="eyebrow">RECONNAISSANCE OFFICIELLE • BUSAF</div><h1 class="title">'+title+'</h1><div class="line"></div><p>La plateforme BuSAF certifie que</p><div class="person">'+n+'</div><p class="statement">'+body+'</p><div class="badge">'+(is100?'DISTINCTION SUPÉRIEURE':'RECONNAISSANCE OFFICIELLE')+'</div><div class="bottom"><div>Émise le<br>'+esc(d.date||new Date().toLocaleDateString('fr-FR'))+'<br><br>Référence<br>'+esc(d.reference||'')+'</div><div class="sign">'+(is100?'Signature numérique du fondateur<br>Halidou Lenglengué':'Académie BuSAF<br>Business Africain')+'</div></div></main><button onclick="window.print()" style="position:fixed;right:18px;bottom:18px;padding:13px 18px;border:0;border-radius:12px;background:#624b35;color:#fff;font:700 13px Arial;box-shadow:0 5px 18px #0002">IMPRIMER / ENREGISTRER EN PDF</button></body></html>';
}
async function busafUploadCertificate(bucket,path,html){
 const r=await fetch(SUPABASE_URL+'/storage/v1/object/'+bucket+'/'+path,{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token,'Content-Type':'text/html; charset=utf-8','x-upsert':'false'},body:html});
 const t=await r.text();if(!r.ok)throw new Error(t||'Enregistrement de l’attestation impossible.');
}
async function busafCertificateFunction(slug,payload){
 if(!state.token)throw Error('Connecte-toi pour consulter ton attestation.');
 const r=await fetch(SUPABASE_URL+'/functions/v1/'+slug,{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
 const t=await r.text();let d={};try{d=t?JSON.parse(t):{};}catch(e){}
 if(!r.ok)throw Error(d.error||d.message||t||'Service des attestations indisponible.');
 return d;
}
async function busafOpenCertificate(bucket,path){
 if(bucket!=='attestations-busaf'||!path)throw Error('Attestation de formation indisponible.');
 const popup=window.open('about:blank','_blank');
 try{const d=await busafCertificateFunction('valider-formation-busaf',{action:'download_certificate'});if(!d.download_url)throw Error('Lien PDF de formation indisponible.');if(popup)popup.location.href=d.download_url;else window.location.href=d.download_url;}
 catch(e){if(popup)popup.close();throw e;}
}
async function busafOpenCommercialCertificate(id){
 if(!id)throw Error('Attestation commerciale indisponible.');
 const popup=window.open('about:blank','_blank');
 try{const d=await busafCertificateFunction('attestations-commerciales-busaf',{action:'download',id});if(!d.download_url)throw Error('Lien PDF commercial indisponible.');if(popup)popup.location.href=d.download_url;else window.location.href=d.download_url;}
 catch(e){if(popup)popup.close();throw e;}
}
async function submitBusafTraining(){
 if(!state.userId||!state.token){openModal('Connexion requise','<div class="notice warning">Connecte-toi pour valider ta formation.</div>');return;}
 const answers=[];for(let i=0;i<5;i++){const el=document.querySelector('input[name="busafTraining'+i+'"]:checked');if(!el){alert('Réponds aux cinq questions.');return;}answers.push(Number(el.value));}
 const expected=[0,1,0,0,0];if(answers.some((v,i)=>v!==expected[i])){openModal('Évaluation non validée','<div class="notice warning">Certaines réponses sont incorrectes. Relis l’Académie BuSAF et recommence. Aucune attestation n’a été délivrée.</div><button class="btn" onclick="closeModal()">REPRENDRE</button>');return;}
 const btn=document.querySelector('.busaf-training-actions .btn');if(btn){btn.disabled=true;btn.textContent='ENREGISTREMENT…';}
 try{
  const old=await loadBusafFormationProgress(true);if(busafFormationIsValid(old)){openModal('Formation déjà validée','<div class="notice success">Ta formation est déjà enregistrée.</div><button class="btn" onclick="closeModal();setScreen(\'certificates\')">MES ATTESTATIONS</button>');return;}
  const ref='BUSAF-FORM-'+(globalThis.crypto?.randomUUID?crypto.randomUUID():Date.now().toString(36)).toUpperCase(),path=state.userId+'/'+ref+'.html';
  await busafUploadCertificate('attestations-busaf',path,busafCertificateHtml('FORMATION',{reference:ref}));
  const saved=await api('/rest/v1/rpc/busaf_valider_formation',{method:'POST',timeoutMs:20000,body:JSON.stringify({p_reponses:answers,p_certificate_path:path,p_certificate_ref:ref})});
  state.busafFormationProgress={user_id:state.userId,modules_valides:[0,1,2,3,4],certificate_path:saved?.certificate_path||path,certificate_ref:saved?.certificate_ref||ref,userId:state.userId,loadedAt:Date.now()};
   try{await loadBusafFormationProgress(true);}catch(pdfError){console.warn('Conversion PDF de l’attestation:',pdfError);}
  openModal('Formation validée','<div class="notice success">Tes cinq réponses sont validées. Ton attestation est conservée dans Supabase.</div><button class="btn" onclick="closeModal();setScreen(\'certificates\')">CONSULTER MES ATTESTATIONS</button>');
 }catch(e){openModal('Validation impossible','<div class="notice error">'+esc(e.message||'Erreur serveur')+'</div><button class="btn" onclick="closeModal()">FERMER</button>');}
 finally{if(btn){btn.disabled=false;btn.textContent='VALIDER MES RÉPONSES';}}
}
function busafOpenCommercialGoal(kind){
 const cs=Array.isArray(state.busafCertificates)?state.busafCertificates:[];
 const s=state.busafAttestationStats||{};
 const is100=kind==='100_cumulees';
 const cert=is100?cs.find(c=>c.type_attestation==='100_cumulees'):cs.filter(c=>c.type_attestation==='10_mensuelles').sort((a,b)=>String(b.periode||'').localeCompare(String(a.periode||'')))[0];
 if(cert&&cert.id){busafOpenCommercialCertificate(cert.id).catch(e=>alert(e.message));return;}
 const count=Number(is100?s.ventes_total:s.ventes_mois)||0,goal=is100?100:10,left=Math.max(0,goal-count);
 openModal(is100?'Mon objectif — 100 ventes':'Mon objectif — 10 ventes','<div class="busaf-cert-card"><b>Mes attestations</b><p>'+(is100?'Attestation supérieure : 100 ventes numériques confirmées au total. Récompense prévue : 25 000 FCFA par mois pendant 3 mois.':'Attestation commerciale : 10 ventes numériques confirmées dans le même mois. Objectif : statut PARTNER.')+'</p><p>Les commandes en attente, expirées ou refusées ne comptent pas.</p></div><div class="notice '+(count>=goal?'success':'warning')+'"><b>Progression : '+Math.min(count,goal)+' / '+goal+'</b><p>'+(count>=goal?'Ton objectif est atteint. Actualise la rubrique pour générer ton attestation.':'Il te reste '+left+' vente(s) numérique(s) confirmée(s) pour obtenir cette attestation.')+'</p></div><button class="btn" onclick="closeModal();loadMemberCertificates(true)">ACTUALISER</button>');
}
function memberCertificates(){
 const r=state.busafFormationProgress,cs=Array.isArray(state.busafCertificates)?state.busafCertificates:[];
 const s=state.busafAttestationStats||{},loaded=!!state.busafCertificatesLoaded;
 const monthly=Math.max(0,Number(s.ventes_mois)||0),total=Math.max(0,Number(s.ventes_total)||0);
 const period=String(s.periode_mois||'');
 const cert10=cs.filter(c=>c.type_attestation==='10_mensuelles').sort((a,b)=>String(b.periode||'').localeCompare(String(a.periode||'')))[0];
 const cert100=cs.find(c=>c.type_attestation==='100_cumulees');
 const f=busafFormationIsValid(r)?'<article class="busaf-cert-card"><b>🎓 Attestation de formation BuSAF</b><p>Les cinq questions sont validées.</p><small>'+esc(r.certificate_ref||'')+'</small><button class="btn" onclick="busafOpenCertificate(\'attestations-busaf\',\''+esc(r.certificate_path)+'\').catch(e=>alert(e.message))">OUVRIR / IMPRIMER</button></article>':'<article class="busaf-cert-card pending"><b>📚 Formation non validée</b><p>Réussis les cinq questions pour obtenir ton attestation.</p><button class="btn" onclick="setScreen(\'trainingCenter\')">COMMENCER</button></article>';
 const goal10='<article class="busaf-goal-card"><div class="busaf-goal-head"><span class="busaf-goal-icon">🏅</span><div><div class="busaf-goal-title">ATTESTATION — 10 VENTES</div><div class="busaf-goal-sub">10 ventes numériques confirmées durant le même mois.</div></div></div><div class="busaf-goal-count">'+(loaded?Math.min(monthly,10):'—')+' / 10</div><div class="busaf-goal-track"><div class="busaf-goal-fill" style="width:'+(loaded?Math.min(100,monthly*10):0)+'%"></div></div><div class="busaf-goal-state">'+(cert10?'Attestation déjà obtenue'+(cert10.periode?' • '+esc(cert10.periode):''):(loaded?(monthly>=10?'Objectif atteint — attestation en préparation':'Progression du mois '+esc(period||'en cours')):'Chargement des ventes confirmées…'))+'</div><button class="btn" onclick="busafOpenCommercialGoal(&quot;10_mensuelles&quot;)">'+(cert10?'OUVRIR MON ATTESTATION':'VOIR MON OBJECTIF')+'</button></article>';
 const goal100='<article class="busaf-goal-card"><div class="busaf-goal-head"><span class="busaf-goal-icon">🏆</span><div><div class="busaf-goal-title">ATTESTATION — 100 VENTES</div><div class="busaf-goal-sub">100 ventes numériques confirmées au total.</div></div></div><div class="busaf-goal-count">'+(loaded?Math.min(total,100):'—')+' / 100</div><div class="busaf-goal-track"><div class="busaf-goal-fill" style="width:'+(loaded?Math.min(100,total):0)+'%"></div></div><div class="busaf-goal-state">'+(cert100?'Attestation officielle obtenue':(loaded?(total>=100?'Objectif atteint — attestation en préparation':'Progression cumulée'):'Chargement des ventes confirmées…'))+'</div><button class="btn" onclick="busafOpenCommercialGoal(&quot;100_cumulees&quot;)">'+(cert100?'OUVRIR MON ATTESTATION':'VOIR MON OBJECTIF')+'</button></article>';
  const list=cs.map(c=>'<article class="busaf-cert-card"><b>'+(c.type_attestation==='100_cumulees'?'🏆 Attestation commerciale — 100 ventes':'✦ Attestation commerciale — 10 ventes')+'</b><p>'+(c.type_attestation==='100_cumulees'?'Objectif cumulatif atteint':'Période : '+esc(c.periode))+'</p><small>'+esc(c.reference||'')+'</small><button class="btn" onclick="busafOpenCommercialCertificate(&quot;'+esc(c.id)+'&quot;).catch(e=>alert(e.message))">OUVRIR / IMPRIMER</button></article>').join('');
 return page('Mes attestations','<div class="busaf-cert-page"><section class="busaf-cert-intro"><small>RECONNAISSANCE BUSAF</small><h2>Mes attestations officielles</h2><p>Formation et distinctions commerciales conservées dans ton espace.</p></section><h3>Formation initiale</h3>'+f+'<h3>Réalisations commerciales</h3>'+goal10+goal100+(list?'<h3>Mes attestations obtenues</h3>'+list:'')+'<div class="notice">Les compteurs prennent en compte uniquement les ventes numériques confirmées. Ouvre une attestation obtenue pour l’imprimer ou l’enregistrer en PDF.</div><button class="btn alt" onclick="loadMemberCertificates(true)">ACTUALISER</button></div>');
}
async function loadMemberCertificates(force=false){
 if(!state.userId||!state.token||state.busafCertificatesLoading)return;
 if(state.busafCertificatesUserId!==state.userId){state.busafCertificates=[];state.busafCertificatesLoaded=false;state.busafAttestationStats=null;state.busafCertificatesUserId=state.userId;}
 state.busafCertificatesLoading=true;
 try{
  await loadBusafFormationProgress(force);
  const data=await busafCertificateFunction('attestations-commerciales-busaf',{action:'get_status'});
  state.busafCertificates=Array.isArray(data?.attestations)?data.attestations:[];
  state.busafAttestationStats={ventes_total:Number(data?.ventes_total||0),ventes_mois:Number(data?.ventes_mois||0),periode_mois:data?.periode_mois||''};
  state.busafCertificatesLoaded=true;state.busafCertificatesError=null;
  if(state.screen==='certificates')render();
 }catch(e){console.warn('Attestations BuSAF:',e);state.busafCertificatesError=e.message||'Chargement impossible';}
 finally{state.busafCertificatesLoading=false;}
}
function memberSupportRequests(){
 const rows=state.supportRequests||[];let html='<button class="btn alt" onclick="refreshMemberSupport()">↻ ACTUALISER</button>';
 if(!rows.length)html+='<div class="rule">Tu n’as pas encore envoyé de demande.</div>';
 rows.forEach(r=>{html+='<article class="rule" style="margin-top:12px"><b>'+esc(r.objet)+'</b><p><small>'+new Date(r.created_at).toLocaleString('fr-FR')+' · '+supportStatus(r.statut)+'</small></p><p style="white-space:pre-wrap">'+esc(r.message)+'</p>'+(r.reponse?'<div class="notice success"><b>Réponse du fondateur</b><p style="white-space:pre-wrap">'+esc(r.reponse)+'</p></div>':'<p>En attente de la réponse du fondateur.</p>')+'</article>';});
 return page('📨 Suivi de mes demandes',html);
}
async function refreshMemberSupport(){try{await loadSupportRequests(false);if(state.screen==="memberSupportRequests")render();}catch(e){console.warn('Chargement assistance BuSAF :',e);if(state.screen==="memberSupportRequests")alert('Chargement impossible : '+(e.message||e));}}

function publicWhy(){return page("🎯 Pourquoi devenir membre",`<div class="rule"><h3>Découvrir avant de s'inscrire</h3><p>Le visiteur peut consulter le Marché, les avantages, les bénéfices, les commissions et les conditions avant de créer son compte.</p></div><div class="rule"><h3>Une fois membre</h3><p>Le membre accède à son Marché, ses achats, son Stock BuSAF, ses invités, son portefeuille et ses commissions.</p></div>`);}
/* =========================
   PAGES MEMBRES
   ========================= */
function marketProductEmoji(p){
 const t=String(p?.nom||p?.name||p?.type_produit||'').toLowerCase();
 if(/chauss|souli|sandale/.test(t))return '👟';
 if(/t-shirt|tee|chemise|pantalon|robe|vetement|vêtement/.test(t))return '👕';
 if(/telephone|téléphone|smartphone|iphone|android/.test(t))return '📱';
 if(/ordinateur|pc|laptop/.test(t))return '💻';
 if(/cosmet|parfum|beauté|beaute/.test(t))return '💄';
 if(/aliment|nourrit|riz|huile/.test(t))return '🍚';
 return '🛍️';
}
let busafMarketContentSummaries={};
async function loadMarketContentSummaries(products){
 const ids=(Array.isArray(products)?products:[]).map(p=>String(p.id)).filter(Boolean);
 if(!ids.length){busafMarketContentSummaries={};return busafMarketContentSummaries;}
 try{
  const rows=await api('/rest/v1/rpc/busaf_marche_contenus_resume',{method:'POST',body:JSON.stringify({p_produit_ids:ids}),timeoutMs:12000});
  const next={};
  (Array.isArray(rows)?rows:[]).forEach(r=>{const k=String(r.produit_id);if(!next[k])next[k]={pdf:false,video:false};if(r.type_contenu==='pdf'||r.mime_type==='application/pdf')next[k].pdf=true;if(r.type_contenu==='video'||String(r.mime_type||'').startsWith('video/'))next[k].video=true;});
  busafMarketContentSummaries=next;
 }catch(e){console.warn('Métadonnées des contenus du Marché:',e);}
 return busafMarketContentSummaries;
}
function marketContentBadges(id){
 const m=busafMarketContentSummaries[String(id)]||{};
 if(!m.pdf&&!m.video)return '';
 return '<div class="busaf-market-media-badges" style="display:flex;gap:7px;flex-wrap:wrap;margin:8px 0">'+(m.video?'<span class="notice" style="padding:5px 8px;margin:0">🎬 Vidéo incluse</span>':'')+(m.pdf?'<span class="notice" style="padding:5px 8px;margin:0">📄 PDF inclus</span>':'')+'</div>';
}
function marketCatalogProducts(){
 const db=state.marketCatalog||[];
 return db.length?db:[];
}
async function loadCurrentBenefit(){
 const d=await api('/rest/v1/rpc/busaf_benefice_actuel',{method:'POST',body:'{}',timeoutMs:10000});
 state.benefitRate=Number(d?.taux||40);state.benefitPromoActive=!!d?.est_promo;state.benefitPromoExpiresAt=d?.expire_at||null;return d;
}
function openBenefitPromoModal(){
 if(!isFounder())return;
 openModal('🎁 Promotion / bénéfice exceptionnel',`<div class="notice success">Le bénéfice normal est de <strong>40 %</strong>. Le taux spécial sera appliqué pendant la durée choisie, puis retour automatique à 40 %.</div><label>Nouveau bénéfice vendeur (%)</label><input id="benefitPromoRate" type="number" min="0.01" max="100" step="0.01" value="${state.benefitPromoActive?state.benefitRate:50}"><label>Durée (heures)</label><input id="benefitPromoHours" type="number" min="1" max="720" step="1" value="24"><p class="small">Exemple : 50 % pendant 24 heures. Maximum 30 jours.</p><button class="btn" onclick="saveBenefitPromo()">🎉 ACTIVER LA PROMOTION</button>${state.benefitPromoActive?'<button class="btn red" onclick="stopBenefitPromo()">ARRÊTER LA PROMOTION</button>':''}<button class="btn alt" onclick="closeModal()">ANNULER</button>`);
}
async function saveBenefitPromo(){
 if(!isFounder())return;const rate=Number(document.getElementById('benefitPromoRate')?.value||0),hours=Number(document.getElementById('benefitPromoHours')?.value||0);
 if(!(rate>0&&rate<=100&&hours>=1&&hours<=720&&Number.isInteger(hours))){alert('Taux de 0,01 à 100 et durée entière de 1 à 720 heures.');return;}
 try{const d=await api('/rest/v1/rpc/busaf_configurer_promo_benefice',{method:'POST',body:JSON.stringify({p_taux:rate,p_duree_heures:hours,p_activer:true}),timeoutMs:15000});state.benefitRate=Number(d?.taux||rate);state.benefitPromoActive=!!d?.est_promo;state.benefitPromoExpiresAt=d?.expire_at||null;closeModal();state.marketCatalogLoaded=false;render();alert('Promotion activée : '+state.benefitRate+' % pendant '+hours+' heure(s).');}catch(e){alert('Promotion non enregistrée : '+(e.message||'Erreur serveur'));}
}
async function stopBenefitPromo(){
 if(!isFounder()||!confirm('Arrêter la promotion et revenir immédiatement à 40 % ?'))return;
 try{const d=await api('/rest/v1/rpc/busaf_configurer_promo_benefice',{method:'POST',body:JSON.stringify({p_taux:null,p_duree_heures:null,p_activer:false}),timeoutMs:15000});state.benefitRate=Number(d?.taux||40);state.benefitPromoActive=false;state.benefitPromoExpiresAt=null;closeModal();state.marketCatalogLoaded=false;render();alert('Promotion arrêtée. Retour à 40 %.');}catch(e){alert('Arrêt impossible : '+(e.message||'Erreur serveur'));}
}
let busafReviewStatsPromise=null;
let busafReviewStatsLoaded=false;
async function loadReviewStats(force=false){
 if(busafReviewStatsLoaded&&!force)return state.reviewStats||{};
 if(busafReviewStatsPromise)return busafReviewStatsPromise;
 const task=(async()=>{
  try{
   const rows=await api("/rest/v1/rpc/busaf_avis_resume",{method:"POST",body:"{}",timeoutMs:10000});
   const stats={};
   (Array.isArray(rows)?rows:[]).forEach(r=>{stats[String(r.produit_id)]={moyenne:Number(r.moyenne||0).toFixed(1),total:Number(r.total||0)};});
   state.reviewStats=stats;
   busafReviewStatsLoaded=true;
   if(["market","public","favorites"].includes(state.screen))render();
   return stats;
  }catch(e){console.warn("Avis BuSAF:",e);return state.reviewStats||{};}
 })();
 busafReviewStatsPromise=task;
 try{return await task;}finally{if(busafReviewStatsPromise===task)busafReviewStatsPromise=null;}
}
async function loadProductReviews(productId){
 return await api("/rest/v1/busaf_avis?select=note,commentaire,created_at&produit_id=eq."+encodeURIComponent(String(productId))+"&order=created_at.desc&limit=10",{timeoutMs:10000});
}
async function submitProductReview(productId,saleId){
 if(!state.userId||!state.token||!state.profile?.id){openModal("Connexion requise","<p>Connecte-toi pour publier un avis.</p>");return;}
 const note=Number(document.getElementById("busafReviewRating")?.value||0);
 const commentaire=String(document.getElementById("busafReviewComment")?.value||"").trim();
 if(note<1||note>5||commentaire.length<5||commentaire.length>600){alert("Choisis une note et écris un commentaire de 5 à 600 caractères.");return;}
 try{
  await api("/rest/v1/busaf_avis",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify({vente_id:saleId,produit_id:String(productId),acheteur_id:state.profile.id,note,commentaire}),timeoutMs:12000});
  await loadReviewStats(true);
  await viewMarketProduct(productId);
 }catch(e){openModal("Avis non publié",'<p>'+esc(e.message||"Cet avis n’a pas pu être enregistré. Vérifie que ton achat est confirmé et qu’aucun avis n’a déjà été publié pour cette commande.")+'</p><button class="btn alt" onclick="closeModal()">FERMER</button>');}
}
function loadMarketCatalog(force=false){
 if(state.marketCatalogLoaded&&!force)return Promise.resolve(state.marketCatalog);
 // Partager la même requête si l'accueil public et la session se chargent ensemble.
 if(state.marketCatalogPromise)return state.marketCatalogPromise;
 const request=(async()=>{
  try{
   // Cette requête fonctionne aussi pour un visiteur non connecté grâce à la policy anon SELECT.
   // Le Marché accepte les produits numériques et physiques ; les archives sont masquées.
   const rows=await api('/rest/v1/produits?select=id,nom,description,prix,benefice_vendeur_fcfa,prix_promotionnel,promotion_active,promotion_debut,promotion_fin,type_produit,createur_id,created_at,image_url,archived_at&archived_at=is.null&order=created_at.desc');
   // Le catalogue ne dépend pas du délai de récupération du taux.
   loadCurrentBenefit().catch(e=>console.warn('Taux de bénéfice BuSAF:',e));

   state.marketCatalog=Array.isArray(rows)?rows.filter(p=>String(p.type_produit||'').toLowerCase()==='digital'):[];
   // Charger les métadonnées PDF/vidéo avant d'afficher le catalogue aux membres.
   // Les fichiers eux-mêmes restent privés jusqu'à la confirmation de l'achat.
   await loadMarketContentSummaries(state.marketCatalog);
   state.marketCatalogLoaded=true;
   return state.marketCatalog;
  }catch(e){
   console.warn('Marché BuSAF public:',e);
   state.marketCatalogLoaded=false;
   state.marketCatalog=[];
   return [];
  }finally{
   if(state.marketCatalogPromise===request)state.marketCatalogPromise=null;
  }
 })();
 state.marketCatalogPromise=request;
 return request;
}
let busafConfirmedPurchasesSyncPromise=null;
let busafConfirmedPurchasesSyncAt=0;
async function syncConfirmedMarketPurchases(){
 if(!state.userId||!state.token||!state.profile?.id)return;
 if(busafConfirmedPurchasesSyncPromise)return busafConfirmedPurchasesSyncPromise;
 const now=Date.now();
 if(now-busafConfirmedPurchasesSyncAt<20000)return;
 busafConfirmedPurchasesSyncAt=now;
 const profileId=String(state.profile.id);
 const task=(async()=>{
  try{
   // Le catalogue et la restauration Auth démarrent en parallèle.
   // Attendre le catalogue évite de manquer les achats confirmés si la requête
   // des ventes termine avant celle des produits.
   await loadMarketCatalog();
   if(String(state.profile?.id||"")!==profileId)return;
   const rows=await api(`/rest/v1/ventes?acheteur_id=eq.${encodeURIComponent(profileId)}&statut=eq.confirmee&select=id,produit_id,montant,reference,date_vente&order=date_vente.asc`);
   if(!Array.isArray(rows)||String(state.profile?.id||"")!==profileId)return;
   let changed=false;
   for(const sale of rows){
     const key=String(sale.id);
     if(state.orders.some(o=>o.mode==="yengapay_purchase"&&String(o.saleId)===key))continue;
     const p=(state.marketCatalog||[]).find(x=>String(x.id)===String(sale.produit_id));
     if(!p)continue;
     const item=state.marketStockItems.find(x=>String(x.productId)===String(p.id));
     if(item)item.qty+=1;
     else state.marketStockItems.push({productId:String(p.id),name:p.nom||"Produit BuSAF",emoji:marketProductEmoji(p),price:Number(p.prix||sale.montant||0),benefit:Number(p.benefice_vendeur_fcfa??(Number(p.prix||sale.montant||0)*Number(state.benefitRate||40)/100)),qty:1});
     state.marketStock+=1;
     state.orders.unshift({id:Date.now()+Math.random(),saleId:key,product:p.nom||"Produit BuSAF",productId:String(p.id),price:Number(p.prix||sale.montant||0),date:sale.date_vente||new Date().toISOString(),mode:"yengapay_purchase",reference:sale.reference||""});
     addNotification("✅ Achat confirmé",`${p.nom||"Produit BuSAF"} est maintenant dans ton Stock BuSAF.`,"market_purchase_confirmed");
     changed=true;
   }
   if(changed)saveState();
  }catch(e){console.warn("Synchronisation des achats BuSAF:",e);}
 })();
 busafConfirmedPurchasesSyncPromise=task;
 try{return await task;}finally{if(busafConfirmedPurchasesSyncPromise===task)busafConfirmedPurchasesSyncPromise=null;}
}
function memberMarket(){
 const all=marketCatalogProducts();
 const products=all.filter(p=>busafTierForPrice(busafProductPrice(p))===busafMarketTier);
 const cards=products.map(publicProductView).join('');
 return '<div class="member-market-v2 busaf-market-hub">'+
  '<section class="member-market-v2-head"><small>ESPACE MEMBRE • ACHAT DE PRODUITS NUMÉRIQUES</small><h1>BUSAF MARKET</h1><p>Choisis librement un marché selon ton budget. Les trois marchés sont accessibles sans classement préalable du membre.</p><div class="member-market-v2-actions"><button onclick="setScreen(\'stockMarket\')">BUSAF RESELLER →</button><button onclick="setScreen(\'orders\')">🧾 Mes commandes</button></div></section>'+
  '<div class="busaf-market-intro"><strong>Marché '+busafMarketTier+' — '+busafTierName(busafMarketTier)+'</strong><span>'+busafTierRange(busafMarketTier)+'</span></div>'+
  busafMarketTierTabs()+
  '<div class="market-page-v2-toolbar"><div><small>BUSAF MARKET • '+busafTierName(busafMarketTier).toUpperCase()+'</small><b>'+products.length+' produit(s)</b></div><button onclick="refreshMarketCatalog()">↻ Actualiser</button></div>'+
  '<div class="public-v2-products" id="marketCardsGrid">'+(cards||'<div class="empty">'+(state.marketCatalogLoaded?'Aucun produit dans ce marché pour le moment.':'Chargement des produits…')+'</div>')+'</div>'+
 '</div>';
}

async function refreshMarketCatalog(){if(isFounder())await Promise.all([loadMarketCatalog(true),loadBoutiqueCatalog(true)]);else await loadMarketCatalog(true);render();}
async function viewMarketProduct(id){
 if(isFounder()){setScreen('founderMarket');return;}
 const p=[...((state.marketCatalog||[])),...((state.boutiqueCatalog||[]))].find(x=>String(x.id)===String(id));
 if(!p)return;
 const promotion=busafProductPromotion(p);
 const price=promotion.price;
 const shareButton=state.userId&&state.profile?'<button class="btn alt" onclick="shareMarketProduct(\''+encodeURIComponent(String(id))+'\')">📲 PARTAGER CE PRODUIT</button>':'';
 openModal('📦 Produit du Marché',`<div class="rule market-product-detail"><h3>${esc(p.nom||'Produit')}</h3><p>${esc(p.description||'')}</p>${marketContentBadges(p.id)}<strong>Prix : ${promotion.active?`<del>${money(promotion.original)}</del> `:''}${money(price)}</strong>${promotion.active?`<p class="market-v3-promo">Promotion individuelle active · économie de ${money(promotion.saving)}</p>`:''}<br><strong>Bénéfice vendeur par revente confirmée : + ${money(price*Number(state.benefitRate||40)/100)}</strong><p class="small">Les fichiers inclus sont accessibles après confirmation de l’achat.</p></div><div id="busafProductReviews"><div class="notice">Chargement des avis vérifiés…</div></div><div class="notice market-product-note">Tu peux partager ce produit sans l'acheter : cela sert au parrainage. Pour le revendre et obtenir le bénéfice vendeur, ton achat doit être confirmé et le produit ajouté à ton dépôt.</div>${shareButton}${state.userId&&state.token?'<button class="btn" onclick="closeModal();startMarketPurchase(\''+encodeURIComponent(String(id))+'\')">💳 ACHETER AVEC E-PAY</button>':'<button class="btn" onclick="closeModal();setScreen(\'signup\')">🔐 CRÉER UN COMPTE POUR ACHETER</button><button class="btn alt" onclick="closeModal();setScreen(\'login\')">DÉJÀ MEMBRE ? SE CONNECTER</button>'}<button class="btn alt" onclick="closeModal()">FERMER</button>`);
 try{
  const reviews=await loadProductReviews(id);
  let reviewHtml='<section class="rule"><h3>Avis des acheteurs</h3>';
  if(Array.isArray(reviews)&&reviews.length){
   reviewHtml+='<div class="busaf-review-list">'+reviews.map(r=>'<article class="busaf-review"><strong>'+('★'.repeat(Number(r.note||0)))+('☆'.repeat(5-Number(r.note||0)))+'</strong><p>'+esc(r.commentaire)+'</p><small>Acheteur vérifié · '+new Date(r.created_at).toLocaleDateString('fr-FR')+'</small></article>').join('')+'</div>';
  }else reviewHtml+='<p>Aucun avis publié pour ce produit.</p>';
  let formHtml='';
  if(state.userId&&state.token&&state.profile?.id){
   const sales=await api('/rest/v1/ventes?select=id&acheteur_id=eq.'+encodeURIComponent(state.profile.id)+'&produit_id=eq.'+encodeURIComponent(String(id))+'&statut=eq.confirmee&order=date_vente.desc&limit=20',{timeoutMs:10000});
   const saleIds=(Array.isArray(sales)?sales:[]).map(x=>String(x.id));
   if(saleIds.length){
    const already=await api('/rest/v1/busaf_avis?select=vente_id&vente_id=in.('+saleIds.join(',')+')',{timeoutMs:10000});
    const reviewed=new Set((Array.isArray(already)?already:[]).map(x=>String(x.vente_id)));
    const eligible=saleIds.find(x=>!reviewed.has(x));
    if(eligible)formHtml='<div class="busaf-review-form"><h4>Donner votre avis</h4><p>Votre achat est confirmé. Votre avis sera publié comme avis d’acheteur vérifié.</p><label for="busafReviewRating">Votre note</label><select id="busafReviewRating"><option value="5">★★★★★ — Excellent</option><option value="4">★★★★☆ — Très bien</option><option value="3">★★★☆☆ — Bien</option><option value="2">★★☆☆☆ — Moyen</option><option value="1">★☆☆☆☆ — Décevant</option></select><label for="busafReviewComment">Votre commentaire</label><textarea id="busafReviewComment" maxlength="600" placeholder="Décris ton expérience avec ce produit…"></textarea><button class="btn" onclick="submitProductReview(\''+String(id)+'\',\''+eligible+'\')">PUBLIER MON AVIS</button></div>';
    else formHtml='<p class="notice">Tu as déjà publié un avis pour chacun de tes achats confirmés de ce produit.</p>';
   }else formHtml='<p class="notice">Les avis sont réservés aux acheteurs dont le paiement est confirmé.</p>';
  }
  const target=document.getElementById('busafProductReviews');
  if(target)target.innerHTML=reviewHtml+formHtml+'</section>';
 }catch(e){const target=document.getElementById('busafProductReviews');if(target)target.innerHTML='<div class="notice">Les avis sont momentanément indisponibles.</div>';}
}

function openSponsorEligibleProducts(ids,errorMessage){
 const allowed=new Set((Array.isArray(ids)?ids:[]).map(String));
 const products=(state.marketCatalog||[]).filter(p=>allowed.has(String(p.id)));
 const content=products.length?'<div class="notice">Pour ton premier achat, choisis un produit déjà acheté et confirmé par ton parrain direct.</div><div class="productgrid">'+products.map(p=>'<div class="product">'+(p.image_url?'<img src="'+esc(p.image_url)+'" alt="" loading="lazy">':'<div class="emoji">📦</div>')+'<h3>'+esc(p.nom||'Produit BuSAF')+'</h3><div class="price">'+money(p.prix||0)+' FCFA</div><button class="btn" onclick="closeModal();startMarketPurchase(\''+String(p.id).replace(/'/g,"\\\'")+'\')">CHOISIR CE PRODUIT</button></div>').join('')+'</div>':'<div class="notice warning">Ton parrain direct n’a pas encore de produit éligible confirmé. Il doit d’abord acheter un produit du Marché. Dès que son paiement sera confirmé, ses produits apparaîtront ici automatiquement.</div>';
 openModal('🛒 Produits de ton parrain direct',content+'<button class="btn alt" onclick="closeModal()">FERMER</button>');
}
async function startMarketPurchase(productId){
 if(!state.userId||!state.token){
   openModal('🔐 Connexion requise',`<div class="notice warning busaf-login-required-message" style="display:block!important;visibility:visible!important;opacity:1!important;height:auto!important;min-height:64px!important;padding:14px!important;margin:12px 0 16px!important;background:#fff8e5!important;border:1px solid #e8d69c!important;border-radius:13px!important;color:#493714!important;font-size:15px!important;font-weight:700!important;line-height:1.55!important;white-space:normal!important;overflow:visible!important">👉 Connecte-toi à ton compte BuSAF pour acheter un produit du Marché. 👈</div><button class="btn" style="display:block!important;visibility:visible!important;opacity:1!important;width:100%!important;min-height:44px!important;margin:8px 0!important" onclick="closeModal();setScreen('login')">SE CONNECTER</button><button class="btn alt" style="display:block!important;visibility:visible!important;opacity:1!important;width:100%!important;min-height:44px!important;margin:8px 0!important" onclick="closeModal()">ANNULER</button>`);
   return;
 }
 if(!(await busafRequireTraining()))return;
 const product=(state.marketCatalog||[]).find(x=>String(x.id)===String(productId));
 if(!product)return;
 try{
   openModal('💳 Préparation du paiement',`<div class="notice">Création sécurisée de ton achat BuSAF…</div>`);
   const response=await fetch(`${SUPABASE_URL}/functions/v1/creer-achat-marche`,{
     method:'POST',
     headers:{
       'Content-Type':'application/json',
       'apikey':SUPABASE_KEY,
       'Authorization':'Bearer '+state.token
     },
     body:JSON.stringify({produit_id:product.id})
   });
   const text=await response.text();
   let data={};
   try{data=text?JSON.parse(text):{};}catch{data={};}
   if(!response.ok){
     if(Array.isArray(data.sponsor_product_ids)){
       openSponsorEligibleProducts(data.sponsor_product_ids,data.error||'Premier achat réservé aux produits déjà achetés par ton parrain direct.');
       return;
     }
     throw new Error(data.error||data.message||data.details?.message||'Impossible de préparer le paiement.');
   }
   if(!data.checkout_url)throw new Error('E-PAY n’a pas retourné de page de paiement.');
   closeModal();
   window.location.href=data.checkout_url;
 }catch(e){
   openModal('❌ Paiement impossible',`<div class="notice error">${esc(e.message||'Une erreur est survenue.')}</div><button class="btn" onclick="closeModal()">OK</button>`);
 }
}
async function deleteMarketProduct(id){
 if(!marketCanPublish()){alert('Seul le fondateur peut gérer les produits du Marché.');return;}
 const p=[...((state.marketCatalog||[])),...((state.boutiqueCatalog||[]))].find(x=>String(x.id)===String(id));
 if(!p)return;
 if(!confirm(`Retirer « ${p.nom||'ce produit'} » du Marché ? Le produit sera masqué aux acheteurs, mais son historique de ventes, ses achats et ses commissions seront conservés.`))return;
 try{
   // Archivage logique : ne jamais effacer un produit référencé par les ventes,
   // les achats ou les stocks. L'historique financier reste intact.
   const archived=await api(`/rest/v1/produits?id=eq.${encodeURIComponent(id)}&archived_at=is.null&select=id`,{
     method:'PATCH',
     headers:{'Prefer':'return=representation'},
     body:JSON.stringify({archived_at:new Date().toISOString()})
   });
   if(!Array.isArray(archived)||!archived.some(x=>String(x.id)===String(id))){
     throw new Error('Supabase n’a pas confirmé le retrait du produit. Vérifie les droits du fondateur.');
   }
   state.marketCatalog=(state.marketCatalog||[]).filter(x=>String(x.id)!==String(id));
   state.boutiqueCatalog=(state.boutiqueCatalog||[]).filter(x=>String(x.id)!==String(id));
   state.marketCatalogLoaded=true;state.boutiqueCatalogLoaded=false;
   render();
   await Promise.all([loadMarketCatalog(true),loadBoutiqueCatalog(true)]);
   render();
   alert('✅ Produit retiré du Marché. Les ventes et les commissions historiques sont conservées.');
 }catch(e){
   alert('❌ Retrait impossible : '+(e.message||'Erreur serveur'));
 }
}
function requestPhysicalPurchase(id){
 const p=(state.marketCatalog||[]).find(x=>String(x.id)===String(id));
 if(!p)return;
 openModal("🛒 Demande d'achat",`<div class="rule"><strong>${esc(p.nom||'Produit')}</strong><br>Prix : ${money(p.prix)}</div><label>Message au vendeur</label><textarea id="physicalMsg" placeholder="Bonjour, je souhaite acheter ce produit."></textarea><button class="btn" onclick="confirmPhysicalPurchase('${String(id).replace(/'/g,"\'")}')">ENVOYER LA DEMANDE</button><button class="btn alt" onclick="closeModal()">ANNULER</button>`);
}
function confirmPhysicalPurchase(id){
 const p=(state.marketCatalog||[]).find(x=>String(x.id)===String(id));
 if(!p)return;
 const msg=document.getElementById('physicalMsg')?.value.trim()||"Demande d'achat";
 state.orders.unshift({id:Date.now(),product:p.nom,productId:p.id,price:Number(p.prix||0),date:new Date().toLocaleString('fr-FR'),mode:'boutique_request',message:msg,ownerId:p.createur_id});
 addNotification("🛒 Demande d'achat",`Demande envoyée pour ${p.nom}. Le vendeur doit confirmer la suite.`,'physical_purchase');
 saveState(); closeModal(); openModal('✅ Demande envoyée',`<div class="notice success">Ta demande pour <strong>${esc(p.nom)}</strong> a été enregistrée.</div><div class="notice">Le vendeur pourra te contacter pour organiser le paiement et la remise du produit.</div><button class="btn" onclick="closeModal();setScreen('orders')">VOIR MES COMMANDES</button>`);
}
function openProductContact(id){
 const p=(state.marketCatalog||[]).find(x=>String(x.id)===String(id));
 if(!p)return;
 openModal('💬 Contacter le vendeur',`<div class="rule"><strong>${esc(p.nom||'Produit')}</strong><br>Prix : ${money(p.prix)}</div><label>Message</label><textarea id="sellerMsg" placeholder="Bonjour, je voudrais plus d'informations."></textarea><button class="btn" onclick="sendSellerMessage('${String(id).replace(/'/g,"\'")}')">ENVOYER</button><button class="btn alt" onclick="closeModal()">ANNULER</button>`);
}
function sendSellerMessage(id){
 const p=(state.marketCatalog||[]).find(x=>String(x.id)===String(id)); if(!p)return;
 const msg=document.getElementById('sellerMsg')?.value.trim(); if(!msg){alert('Message obligatoire.');return;}
 state.notifications.unshift({id:Date.now(),title:'💬 Message vendeur',text:`Message préparé pour ${p.nom}.`,date:new Date().toLocaleString('fr-FR'),read:false,type:'seller_message'});
 saveState(); closeModal(); openModal('Message',`<div class="notice success">Ton message concernant <strong>${esc(p.nom)}</strong> est enregistré dans tes demandes.</div><button class="btn" onclick="closeModal()">OK</button>`);
}
function openMarketProductForm(editId=''){
 if(!marketCanPublish()){openModal('🔒 Marché BuSAF',`<div class="notice warning">Seul le fondateur peut gérer les produits du Marché BuSAF.</div><button class="btn" onclick="closeModal()">OK</button>`);return;}
 const p=editId?([...((state.marketCatalog||[])),...((state.boutiqueCatalog||[]))].find(x=>String(x.id)===String(editId))):null;
 const title=p?'✏️ Modifier le produit':'➕ Ajouter un produit au Marché BuSAF';
 openModal(title,`<label>Photo du produit ${p?'(laisser vide pour conserver la photo)':'(facultative)'}</label><input id="mpPhoto" type="file" accept="image/*"><label>Nom du produit</label><input id="mpName" value="${esc(p?.nom||'')}" placeholder="Nom"><label>Prix de vente (FCFA)</label><input id="mpPrice" type="number" min="1" value="${p?.prix??''}" placeholder="Prix"><div class="notice"><strong>Bénéfice vendeur automatique : 40 %</strong><br>Sans promotion, 40 % du prix normal. Pendant une promotion active, 40 % du prix promotionnel réellement appliqué.</div><div class="rule"><strong>🏷️ Promotion individuelle de ce produit</strong><p>Cette promotion concerne uniquement cette fiche. Les autres produits et le bénéfice vendeur restent inchangés.</p><label style="display:flex;gap:8px;align-items:center"><input id="mpPromoEnabled" type="checkbox" ${p?.promotion_active?'checked':''}> Activer la promotion</label><label>Prix promotionnel (FCFA)</label><input id="mpPromoPrice" type="number" min="1" step="1" value="${p?.prix_promotionnel??''}" placeholder="Ex. 12 500"><label>Début de la promotion</label><input id="mpPromoStart" type="datetime-local" value="${busafDateInput(p?.promotion_debut)}"><label>Fin de la promotion</label><input id="mpPromoEnd" type="datetime-local" value="${busafDateInput(p?.promotion_fin)}"><small>Le prix normal sera automatiquement rétabli à la fin de la période.</small></div><label>Description</label><textarea id="mpDesc" placeholder="Description du produit">${esc(p?.description||'')}</textarea><div class="rule"><strong>🎬 Fichier du produit (facultatif)</strong><p>Ajoute directement une vidéo ou un PDF pendant la création. Formats : PDF, MP4, WebM, MOV — maximum 500 Mo.</p><label>Titre du fichier</label><input id="mpContentTitle" type="text" maxlength="140" placeholder="Titre de la vidéo ou du PDF"><label>Vidéo ou PDF</label><input id="mpContentFile" type="file" accept="application/pdf,video/mp4,video/webm,video/quicktime"><label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input id="mpContentDownload" type="checkbox"> Autoriser le téléchargement si c'est un PDF</label></div><div class="notice success"><strong>Produit numérique uniquement</strong><br>Le compte fondateur publie uniquement des produits numériques (PDF, vidéos, formations et documents). Les produits physiques sont réservés aux Boutiques des membres et Partners.</div><div class="notice">${p?'Les modifications seront enregistrées directement dans public.produits.':'La publication sera enregistrée directement dans public.produits.'} Aucun achat n'est disponible dans l'espace Fondateur.</div><button class="btn" onclick="saveMarketProduct('${String(editId||'')}')">${p?'💾 ENREGISTRER LES MODIFICATIONS':'VALIDER ET PUBLIER'}</button><button class="btn alt" onclick="closeModal()">ANNULER</button>`);
}
async function saveMarketProduct(editId=''){
 if(!marketCanPublish()){
   alert('Seul le fondateur peut gérer les produits du Marché.');
   return;
 }
 if(!state.userId||!state.token){
   alert('Session BuSAF absente. Déconnecte-toi puis reconnecte-toi avec le compte fondateur.');
   return;
 }
 let savedProduct=null;
 let name='',price=0,benefit=0;
 let contentAdded=false,contentWarning='';
 const submitButton=document.querySelector('#modalbox button[onclick^="saveMarketProduct"]');
 if(submitButton){submitButton.disabled=true;submitButton.textContent='PUBLICATION EN COURS…';}
 try{
   // Le profil déjà chargé suffit : éviter une lecture réseau avant chaque publication.
   if(!state.profile?.id)await loadProfile();
   const creatorId=founderProfileId();
   if(!creatorId)throw new Error('Profil fondateur introuvable.');
   const f=document.getElementById('mpPhoto')?.files?.[0];
   name=document.getElementById('mpName')?.value.trim()||'';
   price=Number(document.getElementById('mpPrice')?.value||0);
   benefit=price*0.40;
   const desc=document.getElementById('mpDesc')?.value.trim()||'';
   const promotionActive=!!document.getElementById('mpPromoEnabled')?.checked;
   const promoPriceRaw=document.getElementById('mpPromoPrice')?.value.trim()||'';
   const promoPrice=promoPriceRaw===''?null:Number(promoPriceRaw);
   const promoStartRaw=document.getElementById('mpPromoStart')?.value||'';
   const promoEndRaw=document.getElementById('mpPromoEnd')?.value||'';
   const promoStart=promoStartRaw?new Date(promoStartRaw).toISOString():null;
   const promoEnd=promoEndRaw?new Date(promoEndRaw).toISOString():null;
   if(promotionActive&&(!Number.isFinite(promoPrice)||promoPrice<=0||promoPrice>=price))throw new Error('Le prix promotionnel doit être positif et inférieur au prix normal.');
   if(promotionActive&&(!promoStart||!promoEnd||new Date(promoStart).getTime()>=new Date(promoEnd).getTime()))throw new Error('Renseigne une date de début et une date de fin valides pour la promotion.');
   const typeProduit='digital';
   if(!name||!Number.isFinite(price)||price<=0)throw new Error('Nom et prix valides obligatoires.');
   if(!Number.isFinite(benefit)||benefit<=0)throw new Error('Le prix doit permettre de calculer le bénéfice vendeur.');
    if(editId){const existing=[...(state.marketCatalog||[]),...(state.boutiqueCatalog||[])].find(x=>String(x.id)===String(editId));if(existing&&String(existing.type_produit||'').toLowerCase()!=='digital')throw new Error('Le fondateur ne peut modifier que des produits numériques.');}

   let image_url=editId?([...((state.marketCatalog||[])),...((state.boutiqueCatalog||[]))].find(x=>String(x.id)===String(editId))?.image_url||null):null;
   if(f){
     if(!f.type.startsWith('image/'))throw new Error('Le fichier doit être une image.');
     if(f.size>5*1024*1024)throw new Error('Image trop lourde : maximum 5 Mo.');
     const ext=(f.name.split('.').pop()||'jpg').toLowerCase().replace(/[^a-z0-9]/g,'')||'jpg';
     const path=`${state.userId}/product-${Date.now()}.${ext}`;
     const uploadController=new AbortController();
     const uploadTimer=setTimeout(()=>uploadController.abort(),15000);
     let uploadResponse,uploadText;
     try{
       uploadResponse=await fetch(`${SUPABASE_URL}/storage/v1/object/marche/${path}`,{
         method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token,'Content-Type':f.type,'x-upsert':'true'},
         body:f,signal:uploadController.signal
       });
       uploadText=await uploadResponse.text();
     }catch(uploadError){
       if(uploadError?.name==='AbortError')throw new Error('L’envoi de la photo dépasse 15 secondes. Réduis sa taille ou réessaie.');
       throw new Error('Connexion impossible pendant l’envoi de la photo.');
     }finally{clearTimeout(uploadTimer);}
     if(!uploadResponse.ok)throw new Error(uploadText||'Upload image impossible.');
     image_url=`${SUPABASE_URL}/storage/v1/object/public/marche/${path}`;
   }

   if(editId){
     const body={Produits:name,nom:name,description:desc,prix:price,benefice_vendeur_fcfa:benefit,prix_promotionnel:promoPrice,promotion_active:promotionActive,promotion_debut:promoStart,promotion_fin:promoEnd,type_produit:typeProduit,image_url};
     const rows=await api(`/rest/v1/produits?id=eq.${encodeURIComponent(editId)}&select=id,nom,description,prix,benefice_vendeur_fcfa,prix_promotionnel,promotion_active,promotion_debut,promotion_fin,type_produit,createur_id,created_at,image_url`,{
       method:'PATCH',headers:{'Prefer':'return=representation'},body:JSON.stringify(body)
     });
     if(!Array.isArray(rows)||!rows[0]?.id)throw new Error('Supabase n’a pas confirmé la modification du produit.');
     savedProduct=rows[0];
   }else{
     const body={Produits:name,nom:name,description:desc,prix:price,benefice_vendeur_fcfa:benefit,prix_promotionnel:promoPrice,promotion_active:promotionActive,promotion_debut:promoStart,promotion_fin:promoEnd,type_produit:typeProduit,createur_id:creatorId,image_url};
     const rows=await api('/rest/v1/produits?select=id,nom,description,prix,benefice_vendeur_fcfa,type_produit,createur_id,created_at,image_url',{
       method:'POST',headers:{'Prefer':'return=representation'},body:JSON.stringify(body)
     });
     savedProduct=Array.isArray(rows)?rows[0]:rows;
     if(!savedProduct?.id)throw new Error('Supabase n’a pas retourné la confirmation de création.');
   }
   // Fichier vidéo/PDF facultatif ajouté dans le même formulaire que le produit.
   const contentFile=document.getElementById('mpContentFile')?.files?.[0];
   if(contentFile){
     if(!state.profile?.id)throw new Error('Produit enregistré, mais profil vendeur indisponible pour associer le fichier.');
     const allowedContent={'application/pdf':'pdf','video/mp4':'video','video/webm':'video','video/quicktime':'video'};
     const contentType=allowedContent[contentFile.type];
     if(!contentType||contentFile.size>524288000)throw new Error('Produit enregistré. Le fichier doit être un PDF, MP4, WebM ou MOV de 500 Mo maximum.');
     const allowDownload=contentType==='pdf'&&!!document.getElementById('mpContentDownload')?.checked;
     const extension=(contentFile.name.split('.').pop()||'bin').toLowerCase().replace(/[^a-z0-9]/g,'');
     const storagePath=state.userId+'/'+savedProduct.id+'/'+crypto.randomUUID()+'.'+extension;
     const encodedPath=storagePath.split('/').map(encodeURIComponent).join('/');
     const mediaResponse=await fetch(SUPABASE_URL+'/storage/v1/object/busaf-contenus-prives/'+encodedPath,{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token,'Content-Type':contentFile.type,'x-upsert':'false'},body:contentFile});
     const mediaRaw=await mediaResponse.text();let mediaResult={};try{mediaResult=mediaRaw?JSON.parse(mediaRaw):{};}catch(_){}
     if(!mediaResponse.ok)throw new Error('Produit enregistré, mais envoi du fichier impossible : '+(mediaResult.message||mediaResult.error||mediaRaw||'erreur inconnue'));
     try{
       const mediaRows=await api('/rest/v1/busaf_contenus_produits?select=id',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({produit_id:savedProduct.id,vendeur_profil_id:state.profile.id,vendeur_user_id:state.userId,titre:(document.getElementById('mpContentTitle')?.value||'').trim()||contentFile.name.replace(/\\.[^.]+$/,''),type_contenu:contentType,storage_path:storagePath,mime_type:contentFile.type,taille_octets:contentFile.size,telechargement_autorise:allowDownload})});
       if(!Array.isArray(mediaRows)||!mediaRows.length)throw new Error('Métadonnées du fichier non confirmées.');
        contentAdded=true;
     }catch(mediaError){
       await fetch(SUPABASE_URL+'/storage/v1/object/busaf-contenus-prives/'+encodedPath,{method:'DELETE',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token}});
       throw new Error('Produit enregistré, mais association du fichier impossible : '+(mediaError.message||'erreur inconnue'));
     }
   }
 }catch(e){
   console.error('BuSAF saveMarketProduct:',e);
   if(!savedProduct){
     const msg=e?.message||'Erreur inconnue.';
     alert('❌ Publication non confirmée : '+msg+' Si le produit apparaît déjà dans le Marché, actualise la liste avant de recommencer pour éviter un doublon.');
     if(submitButton){submitButton.disabled=false;submitButton.textContent=editId?'💾 ENREGISTRER LES MODIFICATIONS':'VALIDER ET PUBLIER';}
     return;
   }
 }
 // À partir d'ici, Supabase a renvoyé l'identifiant : la publication est confirmée.
 closeModal();
 state.marketCatalogLoaded=false;
 openModal(editId?'✅ Produit modifié':'✅ Produit publié',
   `<div class="notice success"><strong>${esc(name||savedProduct.nom||'Produit BuSAF')}</strong> est ${editId?'enregistré avec les modifications':(savedProduct.type_produit==='physical'?'publié dans les Boutiques BuSAF':'publié dans le Marché numérique BuSAF')}. </div><div class="notice">Prix : ${money(price||savedProduct.prix||0)}<br>Confirmation : Supabase a retourné l’identifiant du produit.</div>${contentWarning?'<div class="notice warning">'+esc(contentWarning)+'</div>':'<div class="notice success">'+(contentAdded?'Vidéo/PDF ajouté avec succès.':'')+'</div>'}<button class="btn" onclick="closeModal()">OK</button>`
 );
 // Les mises à jour secondaires ne doivent jamais transformer une publication réussie en message d'échec.
 Promise.resolve().then(async()=>{
   try{
     const rows=savedProduct.type_produit==='physical'?await loadBoutiqueCatalog(true):await loadMarketCatalog(true);
     if(Array.isArray(rows)&&rows.some(p=>String(p.id)===String(savedProduct.id))){if(savedProduct.type_produit==='physical')state.boutiqueCatalogLoaded=true;else state.marketCatalogLoaded=true;}
   }catch(e){console.warn('Produit publié; actualisation du catalogue différée:',e);}
   if(!editId)logSharedBusafEvent('produit_marche','🛒 Nouveau produit du Marché',{nom,prix}).catch(()=>{});
   try{if(state.screen==='founderMarket'||state.screen==='market')render();}catch(e){console.warn('Rendu après publication différé:',e);}
 });
}

/* ===== Bibliothèque multimédia sécurisée BuSAF ===== */
async function loadMyProductContents(force=false){
 if(!state.userId||!state.token)return;
 if(state.myContentsLoading)return;
 if(!state.profile?.id){try{await loadProfile();}catch(e){state.myContentsError=e?.message||'Profil indisponible.';return;}}
 if(!state.profile?.id){state.myContentsError='Profil BuSAF introuvable.';return;}
 if(state.myContentsLoaded&&!force)return;
 state.myContentsLoading=true;
 try{
  // Charger directement les produits du propriétaire, y compris les brouillons
  // invisibles dans les catalogues publics tant que les frais ne sont pas confirmés.
  const owner=String(state.profile.id);
  const ownRows=await api('/rest/v1/produits?select=id,nom,description,prix,type_produit,createur_id,created_at,image_url,archived_at&createur_id=eq.'+encodeURIComponent(owner)+'&order=created_at.desc',{method:'GET',timeoutMs:20000});
  if(!Array.isArray(ownRows))throw new Error('La liste de tes produits n’a pas été confirmée par Supabase.');
  state.myContentsProducts=[...new Map(ownRows.map(p=>[String(p.id),p])).values()];
  const rows=await api('/rest/v1/busaf_contenus_produits?select=id,produit_id,titre,type_contenu,mime_type,taille_octets,telechargement_autorise,created_at&vendeur_user_id=eq.'+encodeURIComponent(state.userId)+'&order=created_at.desc');
  state.myContentsRows=Array.isArray(rows)?rows:[];
  state.myContentsLoaded=true;state.myContentsError='';
 }catch(e){state.myContentsError=e?.message||'Chargement impossible.';console.warn('Mes contenus BuSAF:',e);}
 finally{state.myContentsLoading=false;}
}
function myContentsScreen(){
 if(!state.myContentsLoaded&&!state.myContentsLoading)setTimeout(()=>loadMyProductContents(true).then(()=>{if(state.screen==='myContents')render();}),0);
 const products=state.myContentsProducts||[],files=state.myContentsRows||[];
 const cards=products.map(p=>{
  const attached=files.filter(f=>String(f.produit_id)===String(p.id));
  const isPhysical=String(p.type_produit||'').toLowerCase()==='physical';
  const label=isPhysical?'Produit physique':'Ancien produit numérique';
  const canAttach=isFounder()||isPhysical;
  const archived=!!p.archived_at;
  const status=archived?'<small style="display:block;color:#8a6b45">Brouillon / retiré du catalogue</small>':'';
  const attachAction=canAttach?'<button class="btn" onclick="openProductContentUpload(\''+p.id+'\')">＋ Ajouter vidéo / PDF</button>':'<div class="notice warning">Ce produit numérique existant ne peut plus recevoir de contenu depuis un compte membre. Les anciens enregistrements sont conservés ; seul le fondateur peut gérer les produits numériques.</div>';
  return '<article class="product" style="padding:14px;margin:10px 0"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b>'+esc(p.nom||p.Produits||'Produit')+'</b><small>'+label+'</small></div>'+status+'<p>'+attached.length+' fichier(s) associé(s)</p>'+attached.map(f=>'<div class="rule" style="display:flex;justify-content:space-between;gap:8px;align-items:center"><span>'+(f.type_contenu==='video'?'🎬':'📄')+' '+esc(f.titre)+'<small style="display:block">'+(f.telechargement_autorise?'Téléchargement PDF autorisé':'Consultation protégée')+'</small></span><button class="btn red small" onclick="deleteProductContent(\''+f.id+'\')">Retirer</button></div>').join('')+attachAction+'</article>';
 }).join('');
 return page('🎬 Mes contenus publiés','<div class="notice">Les membres peuvent joindre une vidéo et/ou un PDF uniquement à leurs produits physiques de Ma Boutique. La création et la publication de produits numériques sont réservées au fondateur. Les fichiers restent privés ; l’accès acheteur dépend de la confirmation serveur de la commande.</div>'+(state.myContentsLoading?'<div class="empty">Chargement de tes produits…</div>':'')+(state.myContentsError?'<div class="notice warning">'+esc(state.myContentsError)+'</div>':'')+(cards||'<div class="empty">Aucun produit associé à ton profil pour le moment. Publie d’abord un produit.</div>')+'<button class="btn alt" onclick="setScreen(\'myLibrary\')">📚 Voir ma bibliothèque d’achats</button>');
}
function openProductContentUpload(productId){
 const p=(state.myContentsProducts||[]).find(x=>String(x.id)===String(productId));if(!p)return;
 if(!isFounder()&&String(p.type_produit||'').toLowerCase()!=='physical'){alert('Un membre peut joindre une vidéo ou un PDF uniquement à son produit physique.');return;}
 openModal('Ajouter une vidéo ou un PDF','<div class="rule"><strong>'+esc(p.nom||'Produit')+'</strong><p>Formats acceptés : PDF, MP4, WebM et MOV. Taille maximale : 500 Mo.</p><label>Titre du contenu</label><input id="busafContentTitle" type="text" maxlength="140" placeholder="Ex. Formation initiale BuSAF"><label>Fichier</label><input id="busafContentFile" type="file" accept="application/pdf,video/mp4,video/webm,video/quicktime"><label style="display:flex;gap:8px;align-items:center;margin-top:12px"><input id="busafContentDownload" type="checkbox"> Autoriser le téléchargement du PDF après achat confirmé</label><p class="notice">La vidéo reste accessible en lecture temporaire dans BuSAF. Aucun fichier privé n’est publié dans un lien public.</p><button class="btn" onclick="uploadProductContent(\''+p.id+'\')">ENREGISTRER LE CONTENU</button><button class="btn alt" onclick="closeModal()">ANNULER</button></div>');
}
async function uploadProductContent(productId){
 const targetProduct=(state.myContentsProducts||[]).find(x=>String(x.id)===String(productId));
 if(!targetProduct){alert('Produit introuvable dans ta liste.');return;}
 if(!isFounder()&&String(targetProduct.type_produit||'').toLowerCase()!=='physical'){alert('Règle BuSAF : un membre peut joindre une vidéo ou un PDF uniquement à un produit physique.');return;}
 const file=document.getElementById('busafContentFile')?.files?.[0];
 const title=(document.getElementById('busafContentTitle')?.value||'').trim()||file?.name?.replace(/\.[^.]+$/,'')||'Contenu';
 const download=!!document.getElementById('busafContentDownload')?.checked;
 if(!state.userId||!state.token||!state.profile?.id){alert('Connecte-toi pour ajouter un contenu.');return;}
 if(!file){alert('Choisis une vidéo ou un fichier PDF.');return;}
 const allowed={'application/pdf':'pdf','video/mp4':'video','video/webm':'video','video/quicktime':'video'};
 const type=allowed[file.type];if(!type||file.size>524288000){alert('Format non accepté ou fichier supérieur à 500 Mo.');return;}
 if(download&&type!=='pdf'){alert('Le téléchargement autorisé concerne uniquement les PDF.');return;}
 const ext=(file.name.split('.').pop()||'bin').toLowerCase().replace(/[^a-z0-9]/g,'');
 const path=state.userId+'/'+productId+'/'+crypto.randomUUID()+'.'+ext;
 const encoded=path.split('/').map(encodeURIComponent).join('/');
 try{
  const response=await fetch(SUPABASE_URL+'/storage/v1/object/busaf-contenus-prives/'+encoded,{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token,'Content-Type':file.type,'x-upsert':'false'},body:file});
  const raw=await response.text();let result={};try{result=raw?JSON.parse(raw):{};}catch(_){}
  if(!response.ok)throw new Error(result.message||result.error||raw||'Envoi du fichier impossible.');
  try{
   const saved=await api('/rest/v1/busaf_contenus_produits?select=id',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({produit_id:productId,vendeur_profil_id:state.profile.id,vendeur_user_id:state.userId,titre:title,type_contenu:type,storage_path:path,mime_type:file.type,taille_octets:file.size,telechargement_autorise:download})});
   if(!Array.isArray(saved)||!saved.length)throw new Error('Les métadonnées du fichier n’ont pas été confirmées.');
  }catch(e){
   await fetch(SUPABASE_URL+'/storage/v1/object/busaf-contenus-prives/'+encoded,{method:'DELETE',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token}});
   throw e;
  }
  closeModal();state.myContentsLoaded=false;await loadMyProductContents(true);render();
  openModal('Contenu enregistré','<div class="notice success">Le fichier est privé et associé au produit. Les membres devront avoir un achat confirmé pour y accéder.</div><button class="btn alt" onclick="closeModal()">FERMER</button>');
 }catch(e){console.error('Ajout contenu BuSAF:',e);alert('Enregistrement impossible : '+(e.message||'erreur inconnue'));}
}
async function deleteProductContent(contentId){
 const row=(state.myContentsRows||[]).find(x=>String(x.id)===String(contentId));if(!row||!confirm('Retirer ce contenu du produit ?'))return;
 try{
  await api('/rest/v1/busaf_contenus_produits?id=eq.'+encodeURIComponent(contentId),{method:'DELETE'});
  const path=String(row.storage_path||'');
  if(path){const encoded=path.split('/').map(encodeURIComponent).join('/');await fetch(SUPABASE_URL+'/storage/v1/object/busaf-contenus-prives/'+encoded,{method:'DELETE',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token}});}
  state.myContentsLoaded=false;await loadMyProductContents(true);render();
 }catch(e){alert('Suppression impossible : '+(e.message||''));}
}
async function callBusafMedia(payload){
 const response=await fetch(SUPABASE_URL+'/functions/v1/busaf-acceder-contenu',{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
 const raw=await response.text();let data={};try{data=raw?JSON.parse(raw):{};}catch(_){}
 if(!response.ok)throw new Error(data.error||'Accès refusé.');return data;
}
async function loadMyLibrary(force=false){
 if(!state.userId||!state.token)return;if(state.myLibraryLoading)return;if(state.myLibraryLoaded&&!force)return;
 state.myLibraryLoading=true;state.myLibraryError='';
 try{const data=await callBusafMedia({action:'library'});state.myLibraryItems=Array.isArray(data.items)?data.items:[];state.myLibraryLoaded=true;}
 catch(e){state.myLibraryError=e.message||'Bibliothèque indisponible.';console.warn('Bibliothèque BuSAF:',e);}
 finally{state.myLibraryLoading=false;}
}
function myLibraryScreen(){
 if(!state.myLibraryLoaded&&!state.myLibraryLoading)setTimeout(()=>loadMyLibrary(true).then(()=>{if(state.screen==='myLibrary')render();}),0);
 const items=state.myLibraryItems||[];
 return page('📚 Ma bibliothèque','<div class="notice">Tes vidéos et PDF deviennent disponibles uniquement après confirmation du paiement. Les commandes physiques exigent aussi une confirmation serveur du paiement et de la commande.</div>'+(state.myLibraryLoading?'<div class="empty">Chargement de tes achats confirmés…</div>':'')+(state.myLibraryError?'<div class="notice warning">'+esc(state.myLibraryError)+'</div>':'')+(items.map(f=>'<article class="product" style="padding:14px;margin:10px 0"><b>'+(f.type_contenu==='video'?'🎬':'📄')+' '+esc(f.titre)+'</b><p>'+esc(f.type_contenu==='video'?'Vidéo':'Document PDF')+'</p><button class="btn" onclick="openPurchasedContent(\''+f.id+'\')">OUVRIR</button>'+(f.type_contenu==='pdf'&&f.telechargement_autorise?'<button class="btn alt" onclick="downloadPurchasedContent(\''+f.id+'\')">TÉLÉCHARGER LE PDF</button>':'')+'</article>').join('')||(!state.myLibraryLoading?'<div class="empty">Aucun contenu acheté et confirmé disponible pour le moment.</div>':'')));
}
async function openPurchasedContent(contentId){
 try{
  const data=await callBusafMedia({action:'access',content_id:contentId,mode:'view'});
  if(data.type==='video')openModal(esc(data.title||'Vidéo de formation'),'<video controls playsinline controlsList="nodownload" disablepictureinpicture style="width:100%;max-height:65vh;background:#111;border-radius:12px"><source src="'+esc(data.signed_url)+'"></video><p class="notice">Lien temporaire sécurisé, valable 15 minutes.</p><button class="btn alt" onclick="closeModal()">FERMER</button>');
  else openModal(esc(data.title||'Document PDF'),'<iframe title="Document BuSAF" src="'+esc(data.signed_url)+'" style="width:100%;height:65vh;border:0;border-radius:10px"></iframe><p class="notice">Consultation par lien temporaire.</p><button class="btn alt" onclick="closeModal()">FERMER</button>');
 }catch(e){openModal('Accès non autorisé','<div class="notice warning">'+esc(e.message||'Aucun achat confirmé.')+'</div><button class="btn alt" onclick="closeModal()">FERMER</button>');}
}
async function downloadPurchasedContent(contentId){
 try{const data=await callBusafMedia({action:'access',content_id:contentId,mode:'download'});window.open(data.signed_url,'_blank','noopener');}
 catch(e){alert(e.message||'Téléchargement non autorisé.');}
}
/* ===== Fin bibliothèque multimédia sécurisée ===== */


function memberBoutique(){
 if(!state.boutiqueCatalogLoaded&&!state.boutiqueCatalogLoading)loadBoutiqueCatalog().then(()=>{if(state.screen==='myBoutique')render();});
 const own=(state.boutiqueCatalog||[]).filter(p=>String(p.createur_id||'')===String(state.profile?.id||''));
 const list=own.length?'<div class="productgrid">'+own.map(p=>'<article class="product boutique-product-card">'+(p.image_url?'<img src="'+esc(p.image_url)+'" alt="'+esc(p.nom||'Produit')+'" loading="lazy">':'<div class="emoji">🏪</div>')+'<div class="boutique-product-body"><h3>'+esc(p.nom||'Produit')+'</h3><div class="price">'+money(p.prix)+'</div><p>'+esc(p.description||'')+'</p><small>Stock : '+Number(p.stock??1)+'</small><div class="boutique-manage-actions"><button class="btn" data-boutique-id="'+esc(String(p.id))+'" onclick="openBoutiqueProductForm(this.dataset.boutiqueId)">MODIFIER</button><button class="btn alt" data-boutique-id="'+esc(String(p.id))+'" onclick="archiveBoutiqueProduct(this.dataset.boutiqueId)">RETIRER</button></div></div></article>').join('')+'</div>':'<div class="empty">'+(state.boutiqueCatalogLoaded?'Tu n’as pas encore publié de produit physique.':'Chargement de ta Boutique…')+'</div>';
 return page("🏪 Ma Boutique",'<div class="statgrid"><div class="stat">Ouverture<strong>GRATUITE</strong></div><div class="stat">Produits publiés<strong>'+own.length+'</strong></div></div><div class="notice">Ajoute tes produits physiques, indique leur prix, leur stock et un numéro WhatsApp si tu souhaites être contacté. Les ventes et remises sont convenues directement avec l’acheteur.</div><button class="btn" onclick="openBoutiqueProductForm()">＋ AJOUTER UN PRODUIT PHYSIQUE</button><button class="btn alt" onclick="setScreen(\'myContents\')">🎬 GÉRER LES VIDÉOS ET PDF</button><button class="btn alt" onclick="setScreen(\'boutiques\')">VOIR LE CATALOGUE PUBLIC →</button>'+list);
}
async function loadBoutiqueCatalog(force=false){
 if(state.boutiqueCatalogLoaded&&!force)return state.boutiqueCatalog||[];
 if(state.boutiqueCatalogPromise)return state.boutiqueCatalogPromise;
 state.boutiqueCatalogLoading=true;
 const task=(async()=>{
  try{
   const rows=await api('/rest/v1/produits?select=id,nom,description,prix,type_produit,createur_id,created_at,image_url,categorie,stock,contact_whatsapp&archived_at=is.null&type_produit=eq.physical&order=created_at.desc',{method:'GET',timeoutMs:20000});
   state.boutiqueCatalog=Array.isArray(rows)?rows:[];
   // Les produits physiques peuvent aussi proposer un PDF/une vidéo en complément.
   await loadMarketContentSummaries(state.boutiqueCatalog);
   state.boutiqueCatalogLoaded=true;
   state.boutiqueCatalogError='';
   return state.boutiqueCatalog;
  }catch(e){
   state.boutiqueCatalogError=e.message||'Catalogue des Boutiques indisponible.';
   state.boutiqueCatalogLoaded=false;
   console.warn('Catalogue physique BuSAF:',e);
   return [];
  }finally{
   state.boutiqueCatalogLoading=false;
   if(state.boutiqueCatalogPromise===task)state.boutiqueCatalogPromise=null;
  }
 })();
 state.boutiqueCatalogPromise=task;
 return task;
}
async function openBoutiqueProductForm(productId){
 if(!state.userId||!state.token){
  openModal('Connexion requise','<div class="notice warning">Connecte-toi pour gérer ta Boutique physique.</div><button class="btn" onclick="closeModal();setScreen(\'login\')">SE CONNECTER</button>');
  return;
 }
 await loadProfile();
 if(!state.profile?.id){openModal('Profil indisponible','<div class="notice warning">Ton profil BuSAF n’est pas chargé. Reconnecte-toi puis réessaie.</div>');return;}
 let current=null;
 if(productId){
  await loadBoutiqueCatalog(true);
  current=(state.boutiqueCatalog||[]).find(p=>String(p.id)===String(productId));
  if(!current||String(current.createur_id)!==String(state.profile.id)){openModal('Accès refusé','<div class="notice warning">Tu ne peux modifier que tes propres produits.</div>');return;}
 }
 openModal(productId?'Modifier le produit physique':'Ajouter un produit physique',
  '<label>Photo du produit '+(productId?'(facultative si tu conserves la photo actuelle)':'')+'</label><input id="bpPhoto" type="file" accept="image/jpeg,image/png,image/webp"><label>Nom du produit</label><input id="bpName" maxlength="120" value="'+esc(current?.nom||'')+'"><label>Catégorie</label><input id="bpCategory" maxlength="80" placeholder="Ex. vêtements, alimentation, beauté…" value="'+esc(current?.categorie||'')+'"><label>Prix (FCFA)</label><input id="bpPrice" type="number" min="1" step="1" oninput="updateBoutiqueFeePreview(this.value)" value="'+esc(String(current?.prix||''))+'"><div id="bpFeePreview" class="notice">Frais de publication : 5 % du prix du produit. Paiement E-PAY à connecter.</div><label>Stock disponible</label><input id="bpStock" type="number" min="0" step="1" value="'+esc(String(current?.stock??1))+'"><label>Description</label><textarea id="bpDesc" rows="3">'+esc(current?.description||'')+'</textarea><div class="rule"><strong>Vidéo ou PDF de présentation (facultatif)</strong><p>Formats : PDF, MP4, WebM, MOV — 500 Mo maximum. Le fichier reste privé et son accès est soumis à la confirmation de la commande.</p><label>Titre du fichier</label><input id="bpContentTitle" type="text" maxlength="140" placeholder="Titre de la vidéo ou du document"><label>Choisir un PDF ou une vidéo</label><input id="bpContentFile" type="file" accept="application/pdf,video/mp4,video/webm,video/quicktime"><label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input id="bpContentDownload" type="checkbox"> Autoriser le téléchargement si c’est un PDF</label></div><label>WhatsApp public du vendeur (avec indicatif pays)</label><input id="bpWhatsapp" type="tel" placeholder="Ex. 22670000000" value="'+esc(current?.contact_whatsapp||'')+'"><div class="notice">Ton numéro WhatsApp sera visible sur cette fiche pour permettre aux acheteurs de te contacter. Ne renseigne que le numéro que tu acceptes de rendre public.</div><button class="btn" onclick="saveBoutiqueProduct(\''+(productId?String(productId):'')+'\')">'+(productId?'ENREGISTRER LES MODIFICATIONS':'ENREGISTRER LE BROUILLON ET CALCULER LES FRAIS')+'</button><button class="btn alt" onclick="closeModal()">ANNULER</button>');
}
function updateBoutiqueFeePreview(value){
 const price=Number(value||0);
 const fee=Number.isFinite(price)&&price>0?Math.ceil(price*0.05):0;
 const el=document.getElementById('bpFeePreview');
 if(el)el.textContent=fee?'Frais obligatoires de publication (5 %) : '+money(fee)+'. Le produit restera invisible jusqu’à confirmation du paiement.':'Frais de publication : 5 % du prix du produit.';
}
async function saveBoutiqueProduct(productId){
 const file=document.getElementById('bpPhoto')?.files?.[0]||null;
 const contentFile=document.getElementById('bpContentFile')?.files?.[0]||null;
 const contentTitle=(document.getElementById('bpContentTitle')?.value||'').trim();
 const allowContentDownload=!!document.getElementById('bpContentDownload')?.checked;
 const name=document.getElementById('bpName')?.value.trim()||'';
 const category=document.getElementById('bpCategory')?.value.trim()||'';
 const price=Number(document.getElementById('bpPrice')?.value||0);
 const stock=Number(document.getElementById('bpStock')?.value||0);
 const description=document.getElementById('bpDesc')?.value.trim()||'';
 const whatsapp=(document.getElementById('bpWhatsapp')?.value||'').replace(/[^0-9+]/g,'').trim();
 if(!name||!Number.isFinite(price)||price<=0||!Number.isInteger(stock)||stock<0){alert('Vérifie le nom, le prix et le stock.');return;}
 if(!productId&&!file){alert('Ajoute une photo pour publier le produit.');return;}
 if(file&&(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>10*1024*1024)){alert('Photo invalide : JPG, PNG ou WEBP, 10 Mo maximum.');return;}
 const allowedContent={'application/pdf':'pdf','video/mp4':'video','video/webm':'video','video/quicktime':'video'};
 const contentType=contentFile?allowedContent[contentFile.type]:null;
 if(contentFile&&(!contentType||contentFile.size>524288000)){alert('Fichier non accepté : PDF, MP4, WebM ou MOV de 500 Mo maximum.');return;}
 if(allowContentDownload&&contentFile&&contentType!=='pdf'){alert('Le téléchargement autorisé concerne uniquement les PDF.');return;}
 if(whatsapp&&whatsapp.replace(/\D/g,'').length<8){alert('Le numéro WhatsApp doit contenir au moins 8 chiffres.');return;}
 if(!state.userId||!state.token){alert('Connecte-toi avant de publier.');return;}
 await loadProfile();
 const creatorId=state.profile?.id;
 if(!creatorId){alert('Profil BuSAF introuvable.');return;}
 let current=null;
 if(productId){
  await loadBoutiqueCatalog(true);
  current=(state.boutiqueCatalog||[]).find(p=>String(p.id)===String(productId));
  if(!current||String(current.createur_id)!==String(creatorId)){alert('Tu ne peux modifier que tes propres produits.');return;}
 }
 try{
  let imageUrl=current?.image_url||'';
  if(file){
   const ext=file.type==='image/png'?'png':file.type==='image/webp'?'webp':'jpg';
   const path=state.userId+'/'+Date.now()+'-'+Math.random().toString(36).slice(2,8)+'.'+ext;
   const response=await fetch(SUPABASE_URL+'/storage/v1/object/boutiques/'+path,{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token,'Content-Type':file.type,'x-upsert':'false'},body:file});
   const txt=await response.text();let data={};try{data=txt?JSON.parse(txt):{};}catch(_){}
   if(!response.ok)throw new Error(data.message||data.error||txt||'Envoi de la photo impossible.');
   imageUrl=SUPABASE_URL+'/storage/v1/object/public/boutiques/'+path;
  }
  const body={Produits:name,nom:name,description,prix:price,type_produit:'physical',createur_id:creatorId,image_url:imageUrl,categorie:category,stock,contact_whatsapp:whatsapp||null};
  let savedPhysicalId=productId||null;
  if(productId){
   const rows=await api('/rest/v1/produits?id=eq.'+encodeURIComponent(productId)+'&createur_id=eq.'+encodeURIComponent(creatorId)+'&select=id',{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(body)});
   if(!Array.isArray(rows)||!rows.length)throw new Error('Supabase n’a pas confirmé la modification.');
  }else{
   const created=await api('/rest/v1/rpc/busaf_creer_brouillon_boutique',{method:'POST',body:JSON.stringify({
    p_nom:name,p_categorie:category,p_prix:price,p_stock:stock,p_description:description,
    p_contact_whatsapp:whatsapp||null,p_image_url:imageUrl
   })});
   const createdRow=Array.isArray(created)?created[0]:created;
   const productIdCreated=createdRow?.produit_id;
   if(!productIdCreated)throw new Error('Supabase n’a pas confirmé la création du brouillon.');
   savedPhysicalId=productIdCreated;
   const publication=await api('/rest/v1/busaf_boutique_publications?select=reference,frais_publication,statut&produit_id=eq.'+encodeURIComponent(productIdCreated)+'&limit=1');
   state.boutiqueLastPublication=Array.isArray(publication)?publication[0]:null;
  }
  if(contentFile){
   const ext=(contentFile.name.split('.').pop()||'bin').toLowerCase().replace(/[^a-z0-9]/g,'')||'bin';
   const storagePath=state.userId+'/'+savedPhysicalId+'/'+crypto.randomUUID()+'.'+ext;
   const encodedPath=storagePath.split('/').map(encodeURIComponent).join('/');
   const mediaResponse=await fetch(SUPABASE_URL+'/storage/v1/object/busaf-contenus-prives/'+encodedPath,{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token,'Content-Type':contentFile.type,'x-upsert':'false'},body:contentFile});
   const mediaRaw=await mediaResponse.text();let mediaResult={};try{mediaResult=mediaRaw?JSON.parse(mediaRaw):{};}catch(_){}
   if(!mediaResponse.ok)throw new Error('Produit enregistré, mais envoi du PDF/vidéo impossible : '+(mediaResult.message||mediaResult.error||mediaRaw||'erreur inconnue'));
   try{
    const savedContent=await api('/rest/v1/busaf_contenus_produits?select=id',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({produit_id:savedPhysicalId,vendeur_profil_id:creatorId,vendeur_user_id:state.userId,titre:contentTitle||contentFile.name.replace(/\\.[^.]+$/,''),type_contenu:contentType,storage_path:storagePath,mime_type:contentFile.type,taille_octets:contentFile.size,telechargement_autorise:contentType==='pdf'&&allowContentDownload})});
    if(!Array.isArray(savedContent)||!savedContent.length)throw new Error('Les métadonnées du fichier ne sont pas confirmées.');
   }catch(contentError){await fetch(SUPABASE_URL+'/storage/v1/object/busaf-contenus-prives/'+encodedPath,{method:'DELETE',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token}});throw new Error('Produit enregistré, mais association du PDF/vidéo impossible : '+(contentError.message||'erreur inconnue'));}
  }
  state.boutiqueCatalogLoaded=false;
  await loadBoutiqueCatalog(true);
  closeModal();render();
  if(productId){
   openModal('Modifications enregistrées','<div class="notice success">'+esc(name)+' : tes modifications sont enregistrées'+(contentFile?' avec le PDF/vidéo privé associé.':'')+'. Aucun nouveau frais de publication n’est appliqué.</div><button class="btn alt" onclick="closeModal()">FERMER</button>');
  }else{
   const publication=state.boutiqueLastPublication||{};
   openModal('Brouillon enregistré — non publié','<div class="notice warning">'+esc(name)+' est enregistré comme brouillon privé'+(contentFile?' avec son PDF/vidéo privé associé.':'')+'. Il reste invisible dans le catalogue public.</div><div class="rule"><strong>Prix du produit :</strong> '+money(price)+'<br><strong>Frais obligatoires (5 %) :</strong> '+money(publication.frais_publication||Math.ceil(price*0.05))+'<br><strong>Référence :</strong> '+esc(publication.reference||'Enregistrée')+'<br><strong>État :</strong> Brouillon privé — frais non réglés.</div><p>Le produit restera invisible jusqu’à la confirmation du paiement de 5 % par E-PAY.</p><button class="btn" onclick="startBoutiquePublicationPayment()">PAYER LES FRAIS AVEC E-PAY</button><button class="btn alt" onclick="closeModal()">FERMER</button>');
  }
 }catch(e){console.error('Publication Boutique:',e);alert('Publication impossible : '+(e.message||'erreur inconnue'));}
}
async function startBoutiquePublicationPayment(){
 const publication=state.boutiqueLastPublication||{};
 const reference=String(publication.reference||'').trim();
 if(!reference){openModal('Paiement impossible','<div class="notice error">Référence de publication introuvable. Le brouillon reste privé.</div><button class="btn alt" onclick="closeModal()">FERMER</button>');return;}
 if(!state.token||!state.profile?.id){openModal('Connexion requise','<div class="notice warning">Reconnecte-toi pour régler les frais de publication.</div>');return;}
 try{
  const response=await fetch(SUPABASE_URL+'/functions/v1/epay-creer-checkout',{
   method:'POST',
   headers:{'Content-Type':'application/json',apikey:SUPABASE_KEY,Authorization:'Bearer '+state.token},
   body:JSON.stringify({type:'publication',reference})
  });
  const raw=await response.text();let data={};try{data=raw?JSON.parse(raw):{};}catch(_){}
  if(!response.ok)throw new Error(data.error||'E-PAY ne peut pas préparer le paiement.');
  if(!data.checkout_url||!/^https:\/\/app\.epaybf\.com\//i.test(data.checkout_url))throw new Error('Lien de paiement E-PAY invalide. Le produit reste privé.');
  window.location.href=data.checkout_url;
 }catch(e){
  openModal('Paiement E-PAY indisponible','<div class="notice error">'+esc(e.message||'Erreur inconnue')+'</div><p>Aucun paiement n’a été confirmé. Ton brouillon reste privé.</p><button class="btn alt" onclick="closeModal()">FERMER</button>');
 }
}
function openBoutiqueContact(productId){
 if(!state.userId||!state.token){
  openModal('Connexion requise','<div class="notice warning">Tu peux consulter les produits physiques sans compte. Connecte-toi pour accéder aux fonctions de contact. Aucun achat ni paiement n’est effectué ici.</div><button class="btn" onclick="closeModal();setScreen(\'login\')">SE CONNECTER</button><button class="btn alt" onclick="closeModal()">CONTINUER À CONSULTER</button>');
  return;
 }
 const p=(state.boutiqueCatalog||[]).find(x=>String(x.id)===String(productId));
 if(!p)return;
 const number=String(p.contact_whatsapp||'').replace(/\D/g,'');
 if(!number){openModal('Contacter le vendeur','<div class="notice">Le vendeur n’a pas renseigné de numéro WhatsApp public.</div><button class="btn alt" onclick="closeModal()">FERMER</button>');return;}
 const msg='Bonjour, je vous contacte depuis les Boutiques BuSAF au sujet de : '+(p.nom||'votre produit')+'. Est-il toujours disponible ?';
 window.open('https://wa.me/'+number+'?text='+encodeURIComponent(msg),'_blank','noopener');
}
async function archiveBoutiqueProduct(productId){
 const p=(state.boutiqueCatalog||[]).find(x=>String(x.id)===String(productId));
 if(!p||String(p.createur_id)!==String(state.profile?.id||''))return;
 if(!window.confirm('Retirer ce produit du catalogue public ?'))return;
 try{
  const rows=await api('/rest/v1/produits?id=eq.'+encodeURIComponent(productId)+'&createur_id=eq.'+encodeURIComponent(state.profile.id)+'&select=id',{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({archived_at:new Date().toISOString()})});
  if(!Array.isArray(rows)||!rows.length)throw new Error('Supabase n’a pas confirmé le retrait.');
  state.boutiqueCatalogLoaded=false;await loadBoutiqueCatalog(true);render();
 }catch(e){alert('Retrait impossible : '+(e.message||''));}
}
function openBoutiqueSale(i){
 const p=(state.boutiqueCatalog||[])[i];
 if(p)openBoutiqueContact(p.id);
}
function confirmBoutiqueSale(){
 openModal('Vente physique','<div class="notice">BuSAF ne prélève pas de paiement physique dans cette étape. Le vendeur et l’acheteur confirment directement la disponibilité, le paiement et la remise.</div><button class="btn alt" onclick="closeModal()">FERMER</button>');
}

async function loadDirectInvites(){
 if(state.directInvitesLoading)return state.directInvites||[];
 state.directInvitesLoading=true;
 state.directInvitesError="";
 try{
   // Attendre la restauration de Supabase si l'espace s'ouvre trop tôt au retour dans l'application.
   if(!state.userId||!state.token||!state.profile?.id){
     const hasSavedSession=!!(localStorage.getItem("busaf_access_token")||localStorage.getItem("busaf_refresh_token"));
     if(hasSavedSession)await restoreAuthenticatedSession();
   }
   if(!state.userId||!state.token||!state.profile?.id){
     throw new Error("La session BuSAF n'a pas pu être restaurée. Vérifie ta connexion puis réessaie.");
   }
   let rows;
   if(isFounder()){
     // Le fondateur consulte ses invités directs depuis les profils réellement liés à son profil.
     const parrainId=encodeURIComponent(state.profile.id);
     rows=await api("/rest/v1/profils_busaf?select=id,nom_complet,telephone,code_parrain,pays,Ville,role,photo_url,created_at&parrain_id=eq."+parrainId+"&order=created_at.desc.nullslast,nom_complet.asc&limit=500",{method:"GET",timeoutMs:20000});
   }else{
     // Pour les membres, utiliser la RPC sécurisée SECURITY DEFINER afin que les règles RLS ne masquent pas leurs invités directs.
     rows=await api("/rest/v1/rpc/busaf_mes_invites_directs",{method:"POST",body:"{}",timeoutMs:20000});
   }
   if(!Array.isArray(rows))throw new Error("Réponse inattendue du serveur pour les invités directs.");
   state.directInvites=rows.map(m=>({...m,ville:m.Ville||m.ville||null}));
   state.directInvitesLoaded=true;
   state.directInvitesLoadedAt=Date.now();
 }catch(e){
   state.directInvitesError=e.message||"Chargement des invités impossible.";
   state.directInvitesLoaded=false;
   console.warn("Invités directs BuSAF :",e);
 }finally{
   state.directInvitesLoading=false;
 }
 return state.directInvites||[];
}
async function retryDirectInvites(){
 state.directInvitesLoaded=false;
 state.directInvitesError="";
 state.directInvitesLoading=false;
 render();
 await loadDirectInvites();
 if(state.screen==="founderDirectInvites"||state.screen==="invites")render();
}

function inviteeAvatarHtml(m){
 const name=String(m?.nom_complet||"Membre BuSAF").trim();
 const initials=name.split(/\\s+/).slice(0,2).map(x=>x.charAt(0)).join("").toUpperCase()||"M";
 const photo=m?.photo_url;
 return photo
  ? `<img class="invitee-avatar" src="${esc(photo)}" alt="Photo de ${esc(name)}" loading="lazy" onerror="this.outerHTML='<span class=&quot;invitee-avatar-fallback&quot;>${esc(initials)}</span>'">`
  : `<span class="invitee-avatar-fallback">${esc(initials)}</span>`;
}
function founderDirectInvites(){
 const members=Array.isArray(state.directInvites)?state.directInvites:[];
 if(!state.directInvitesLoaded && !state.directInvitesLoading && !state.directInvitesError){
   loadDirectInvites().then(()=>{if(state.screen==="founderDirectInvites")render();});
 }
 return page("👥 MES INVITÉS DIRECTS",`
  <div class="invite-page">
   <div class="invite-hero"><span>👑 ESPACE FONDATEUR</span><h2>Mes invités directs</h2><p>Cette liste contient uniquement les personnes directement parrainées par le compte Fondateur.</p></div>
   <div class="statgrid"><div class="stat">Invités directs<strong>${members.length}</strong></div></div>
   <button class="btn alt" onclick="retryDirectInvites()">🔄 RÉESSAYER / ACTUALISER</button>
   ${state.directInvitesError?`<div class="notice error">Chargement impossible : ${esc(state.directInvitesError)}</div>`:""}
   ${(state.directInvitesLoading&&!state.directInvitesLoaded)?`<div class="empty">Chargement des invités…</div>`:members.length?`<div class="invitee-list">${members.map(m=>`<article class="invitee-card">${inviteeAvatarHtml(m)}<div class="invitee-details"><strong>${esc(m.nom_complet||"Nom non renseigné")}</strong>${m.telephone?`<div>${esc(m.telephone)}</div>`:""}${m.code_parrain?`<small>Code : ${esc(m.code_parrain)}</small>`:""}${m.pays?`<div>${esc(countryFlag(m.pays))} ${esc(m.pays)}</div>`:""}</div></article>`).join("")}</div>`:`<div class="empty">Aucun invité direct enregistré pour ce compte.</div>`}
   <button class="btn alt" onclick="setScreen('founder')">← RETOUR AU CENTRE DE CONTRÔLE</button>
  </div>`);
}

function memberInvites(){
 const allowed=canInvite();
 const members=Array.isArray(state.directInvites)?state.directInvites:[];
 if(!state.directInvitesLoaded && !state.directInvitesLoading && !state.directInvitesError){
   loadDirectInvites().then(()=>{if(state.screen==="invites")render();});
 }
 return page("👥 Mes Invités Directs",`
 <div class="invite-page">
   <div class="invite-hero"><span>🤝 MON RÉSEAU DIRECT</span><h2>Mes invités</h2><p>Retrouve les personnes inscrites directement avec ton code de parrainage.</p></div>
   <div class="statgrid"><div class="stat">Invités directs<strong>${members.length}</strong></div><div class="stat">Limite<strong>Illimitée</strong></div></div>
   <button class="btn invite-share-button" onclick="invite()">📲 PARTAGER / INVITER UN AMI</button>
   <button class="btn alt" onclick="state.directInvitesLoaded=false;loadDirectInvites().then(()=>render())">🔄 ACTUALISER MES INVITÉS</button>
   ${state.directInvitesError?`<div class="notice error">Impossible de charger les invités : ${esc(state.directInvitesError)}</div>`:""}
    <div class="notice success">Tu peux inviter gratuitement, sans achat préalable. La règle d’achat s’applique au premier achat du nouveau membre : il doit choisir un produit numérique déjà acheté par son parrain direct.</div>
   <div class="rule"><h3>📋 Comment inviter ?</h3><ol><li>Appuie sur <strong>PARTAGER / INVITER UN AMI</strong>.</li><li>Choisis WhatsApp ou une autre application de partage.</li><li>Ton invité s'inscrit avec ton lien personnel.</li><li>Son profil apparaîtra ici après son inscription et le rattachement du parrainage.</li></ol></div>
   <h3 class="invite-list-title">👥 Liste de mes invités directs</h3>
   ${state.directInvitesLoading?`<div class="empty">Chargement des invités…</div>`:members.length?`<div class="invitee-list">${members.map(m=>`<article class="invitee-card">${inviteeAvatarHtml(m)}<div class="invitee-details"><strong>${esc(m.nom_complet||"Nom non renseigné")}</strong>${m.telephone?`<div>📱 ${esc(m.telephone)}</div>`:""}${m.code_parrain?`<small>🎟️ Code : ${esc(m.code_parrain)}</small>`:""}${m.pays?`<div>${esc(countryFlag(m.pays))} ${esc(m.pays)}</div>`:""}</div></article>`).join("")}</div>`:`<div class="empty">Aucun invité direct trouvé pour le moment. Les nouveaux inscrits apparaîtront ici dès que leur compte sera lié à ton code de parrainage.</div>`}
 </div>`);
}

async function loadMemberOrders(force=false){
 if(!state.profile?.id||!state.token){state.memberOrdersError="Connecte-toi pour consulter tes commandes.";state.memberOrdersLoaded=false;return;}
 const now=Date.now();
 if(state.memberOrdersLoading)return;
 if(!force&&state.memberOrdersLoaded&&now-(state.memberOrdersLoadedAt||0)<15000)return;
 state.memberOrdersLoading=true;state.memberOrdersError="";
 const profileId=String(state.profile.id),id=encodeURIComponent(profileId);
 try{
  const [salesResult,purchasesResult]=await Promise.allSettled([
   api('/rest/v1/ventes?select=id,produit_id,montant,statut,reference,moyen_paiement,date_vente,created_at,produit:produits(nom,description,image_url)&acheteur_id=eq.'+id+'&order=created_at.desc&limit=200',{timeoutMs:15000}),
   api('/rest/v1/achats_marche?select=id,produit_id,montant,statut,reference_paiement,moyen_paiement,created_at,updated_at,produit:produits(nom,description,image_url)&acheteur_id=eq.'+id+'&order=created_at.desc&limit=200',{timeoutMs:15000})
  ]);
  if(String(state.profile?.id||"")!==profileId)return;
  const sales=salesResult.status==="fulfilled"&&Array.isArray(salesResult.value)?salesResult.value:[];
  const purchases=purchasesResult.status==="fulfilled"&&Array.isArray(purchasesResult.value)?purchasesResult.value:[];
  if(salesResult.status==="rejected"&&purchasesResult.status==="rejected")throw salesResult.reason||purchasesResult.reason||new Error("Historique indisponible");
  const rows=sales.map(x=>({...x,_source:"vente",_date:x.date_vente||x.created_at,_reference:x.reference||x.id}));
  const saleKeys=new Set(rows.map(x=>String(x.reference||"")).filter(Boolean));
  purchases.forEach(x=>{
   const ref=String(x.reference_paiement||"");
   if(ref&&saleKeys.has(ref))return;
   rows.push({...x,_source:"achat",_date:x.created_at,_reference:ref||x.id});
  });
  rows.sort((a,b)=>new Date(b._date||0)-new Date(a._date||0));
  state.memberOrders=rows;state.memberOrdersLoaded=true;state.memberOrdersLoadedAt=Date.now();
  state.memberOrdersSources={sales:sales.length,purchases:purchases.length};
  state.memberOrdersError=salesResult.status==="rejected"?"Certaines commandes historiques n’ont pas pu être lues.":purchasesResult.status==="rejected"?"Les anciennes commandes sont momentanément indisponibles.":"";
 }catch(e){
  state.memberOrdersError=e?.message||"Impossible de charger les commandes.";
  state.memberOrdersLoaded=false;
 }finally{
  state.memberOrdersLoading=false;
  if(state.screen==="orders")render();
 }
}
function memberOrderStatus(value){
 const s=String(value||"").toLowerCase();
 if(["confirmee","confirme","validee","valide","payee","paye","success","succeeded"].includes(s))return {label:"Paiement confirmé",kind:"success"};
 if(["en_attente","pending","en cours","processing"].includes(s))return {label:"Paiement en attente",kind:"pending"};
 if(["expiree","expired","annule","annulée","cancelled","canceled"].includes(s))return {label:"Expirée / annulée",kind:"muted"};
 if(["echec","échec","failed","refusee","refusé","refused"].includes(s))return {label:"Paiement échoué / refusé",kind:"error"};
 return {label:String(value||"Statut à vérifier").replace(/_/g," "),kind:"pending"};
}
function setMemberOrdersFilter(filter){state.memberOrdersFilter=filter;render();}
function memberOrders(){
 const rows=Array.isArray(state.memberOrders)?state.memberOrders:[];
 const counts={all:rows.length,success:0,pending:0,closed:0};
 rows.forEach(x=>{const k=memberOrderStatus(x.statut).kind;if(k==="success")counts.success++;else if(k==="pending")counts.pending++;else counts.closed++;});
 const filter=state.memberOrdersFilter||"all";
 const shown=rows.filter(x=>{const k=memberOrderStatus(x.statut).kind;return filter==="all"||(filter==="success"&&k==="success")||(filter==="pending"&&k==="pending")||(filter==="closed"&&(k==="muted"||k==="error"));});
 const content=state.memberOrdersLoading&&!state.memberOrdersLoaded
  ?'<div class="empty">Chargement de ton historique depuis BuSAF…</div>'
  :state.memberOrdersError&&!state.memberOrdersLoaded
   ?'<div class="notice error">'+esc(state.memberOrdersError)+'</div>'
   :shown.length?shown.map(o=>{
    const st=memberOrderStatus(o.statut),p=o.produit||{},date=o._date?new Date(o._date).toLocaleString("fr-FR"):"Date non renseignée";
    const updated=o.updated_at?new Date(o.updated_at).toLocaleString("fr-FR"):"";
    return '<article class="busaf-order-card order-'+st.kind+'">'+(p.image_url?'<img class="busaf-order-image" src="'+esc(p.image_url)+'" alt="" loading="lazy">':'<div class="busaf-order-image-placeholder">📦</div>')+'<div class="busaf-order-main"><div class="busaf-order-top"><strong>'+esc(p.nom||"Produit numérique BuSAF")+'</strong><span class="busaf-order-status '+st.kind+'">'+esc(st.label)+'</span></div><div class="busaf-order-price">'+money(o.montant)+'</div><div class="busaf-order-meta"><span>Réf. '+esc(String(o._reference||o.id||"—"))+'</span><span>'+esc(o.moyen_paiement||"Paiement non précisé")+'</span><span>'+esc(date)+'</span>'+(updated?'<span>Mis à jour : '+esc(updated)+'</span>':'')+'</div>'+(p.description?'<p>'+esc(p.description)+'</p>':'')+(o.produit_id?'<button class="btn alt" onclick="viewMarketProduct(\''+String(o.produit_id).replace(/'/g,"\'")+'\')">VOIR LE PRODUIT</button>':'')+'</div></article>';
   }).join("")
   :'<div class="busaf-orders-empty"><span>🧾</span><b>'+ (rows.length?'Aucune commande dans cette catégorie.':'Aucune commande enregistrée pour le moment.')+'</b><p>Les achats et leur statut apparaîtront ici dès qu’ils seront enregistrés sur ton compte.</p></div>';
 setTimeout(()=>loadMemberOrders(),0);
 return page("📦 Mes Commandes",'<div class="busaf-orders-page"><section class="busaf-orders-summary"><div><small>TOUTES LES COMMANDES</small><strong>'+counts.all+'</strong></div><div><small>CONFIRMÉES</small><strong>'+counts.success+'</strong></div><div><small>EN ATTENTE</small><strong>'+counts.pending+'</strong></div></section><nav class="busaf-orders-filters" aria-label="Filtrer les commandes"><button class="'+(filter==="all"?"active":"")+'" onclick="setMemberOrdersFilter(\'all\')">Toutes <b>'+counts.all+'</b></button><button class="'+(filter==="success"?"active":"")+'" onclick="setMemberOrdersFilter(\'success\')">Confirmées <b>'+counts.success+'</b></button><button class="'+(filter==="pending"?"active":"")+'" onclick="setMemberOrdersFilter(\'pending\')">En attente <b>'+counts.pending+'</b></button><button class="'+(filter==="closed"?"active":"")+'" onclick="setMemberOrdersFilter(\'closed\')">Non abouties <b>'+counts.closed+'</b></button></nav><div class="notice">Une commande est considérée comme validée uniquement après confirmation effective du paiement. Les paiements en attente, expirés ou refusés ne sont pas comptés comme des achats confirmés.</div><div class="busaf-orders-list">'+content+'</div><button class="btn alt" onclick="loadMemberOrders(true)">🔄 ACTUALISER MES COMMANDES</button><button class="btn" onclick="setScreen(\'market\')">CONTINUER MES ACHATS</button><button class="btn alt" onclick="setScreen(\'stockMarket\')">VOIR MON STOCK</button></div>');
}
function profilePhotoHtml(){
 const url=state.profile?.photo_url||"";
 const initial=(state.profile?.nom_complet||"M").trim().charAt(0).toUpperCase()||"M";
 return url
   ? `<img class="profile-photo" src="${esc(url)}" alt="Photo de profil">`
   : `<div class="profile-photo-placeholder">${esc(initial)}</div>`;
}

let profilePhotoEditor=null;

function openProfilePhotoForm(){
 if(!state.userId||!state.token){
   alert("Tu dois être connecté pour modifier ta photo de profil.");
   return;
 }
 openModal("📷 Photo de profil",`
   <div class="photo-editor">
     <div id="photoStage" class="photo-stage"><div class="empty">${state.profile?.photo_url?"Chargement de ta photo actuelle…":"Choisis une photo pour commencer."}</div></div>
     <div class="photo-controls">
       <button type="button" onclick="photoZoom(-0.12)">−</button>
       <input id="photoZoomRange" type="range" min="1" max="3" step="0.01" value="1" oninput="photoZoomTo(this.value)">
       <button type="button" onclick="photoZoom(0.12)">+</button>
     </div>
     <button type="button" class="btn alt" onclick="centerProfilePhoto()">↺ RECADRER AU CENTRE</button>
     <div class="small center">Tu peux recadrer et zoomer ta photo actuelle à tout moment, ou en choisir une nouvelle. Déplace-la avec ton doigt et ajuste le zoom avec la barre ou − / +.</div>
     <label>Choisir une photo</label>
     <input id="profilePhotoFile" type="file" accept="image/*" onchange="prepareProfilePhoto(this)">
     <button class="btn" onclick="saveCroppedProfilePhoto()">✅ ENREGISTRER LA PHOTO</button>
     <button class="btn alt" onclick="closeModal()">ANNULER</button>
   </div>
 `);
 profilePhotoEditor=null;
 if(state.profile?.photo_url)prepareExistingProfilePhoto(state.profile.photo_url);
}

function prepareExistingProfilePhoto(url){
 const img=new Image();img.crossOrigin="anonymous";
 img.onload=()=>{
  const stage=document.getElementById("photoStage");if(!stage)return;
  stage.innerHTML='<img id="profilePhotoEditorImage" src="'+esc(url)+'" alt="Prévisualisation"><div class="photo-crop-circle"></div>';
  profilePhotoEditor={img,scale:1,x:0,y:0,dragging:false,lastX:0,lastY:0};
  requestAnimationFrame(()=>layoutProfilePhoto());
  const el=document.getElementById("profilePhotoEditorImage");
  el.addEventListener("pointerdown",photoPointerDown);
  window.addEventListener("pointermove",photoPointerMove);window.addEventListener("pointerup",photoPointerUp);
 };
 img.onerror=()=>{const stage=document.getElementById("photoStage");if(stage)stage.innerHTML='<div class="empty">Impossible de charger la photo actuelle. Choisis une nouvelle photo.</div>';};
 img.src=url;
}

function prepareProfilePhoto(input){
 const file=input?.files?.[0];
 if(!file)return;
 if(!file.type.startsWith("image/")){alert("Le fichier doit être une image.");input.value="";return;}
 if(file.size>10*1024*1024){alert("La photo doit faire au maximum 10 Mo.");input.value="";return;}
 const reader=new FileReader();
 reader.onload=()=>{
   const img=new Image();
   img.onload=()=>{
     const stage=document.getElementById("photoStage");
     if(!stage)return;
     stage.innerHTML=`<img id="profilePhotoEditorImage" src="${reader.result}" alt="Prévisualisation"><div class="photo-crop-circle"></div>`;
     profilePhotoEditor={img,scale:1,x:0,y:0,dragging:false,lastX:0,lastY:0};
     requestAnimationFrame(()=>layoutProfilePhoto());
     const el=document.getElementById("profilePhotoEditorImage");
     el.addEventListener("pointerdown",photoPointerDown);
     window.addEventListener("pointermove",photoPointerMove);
     window.addEventListener("pointerup",photoPointerUp);
   };
   img.src=reader.result;
 };
 reader.readAsDataURL(file);
}

function layoutProfilePhoto(){
 const e=profilePhotoEditor,stage=document.getElementById("photoStage"),img=document.getElementById("profilePhotoEditorImage");
 if(!e||!stage||!img)return;
 const cover=Math.max(stage.clientWidth/e.img.naturalWidth,stage.clientHeight/e.img.naturalHeight);
 e.baseScale=cover;
 e.scale=1;
 e.x=0;e.y=0;
 applyProfilePhotoTransform();
 const r=document.getElementById("photoZoomRange");if(r)r.value="1";
}
function applyProfilePhotoTransform(){
 const e=profilePhotoEditor,img=document.getElementById("profilePhotoEditorImage");
 if(!e||!img)return;
 const scale=e.baseScale*e.scale;
 img.style.width=e.img.naturalWidth*scale+"px";
 img.style.height=e.img.naturalHeight*scale+"px";
 img.style.transform=`translate(${e.x}px,${e.y}px)`;
}
function photoZoom(delta){
 if(!profilePhotoEditor)return;
 photoZoomTo(Number(profilePhotoEditor.scale||1)+delta);
}
function photoZoomTo(value){
 if(!profilePhotoEditor)return;
 profilePhotoEditor.scale=Math.max(1,Math.min(3,Number(value)||1));
 applyProfilePhotoTransform();
 const r=document.getElementById("photoZoomRange");if(r)r.value=profilePhotoEditor.scale;
}
function photoPointerDown(ev){
 if(!profilePhotoEditor)return;
 profilePhotoEditor.dragging=true;profilePhotoEditor.lastX=ev.clientX;profilePhotoEditor.lastY=ev.clientY;ev.currentTarget.setPointerCapture?.(ev.pointerId);
}
function photoPointerMove(ev){
 const e=profilePhotoEditor;if(!e?.dragging)return;
 e.x+=ev.clientX-e.lastX;e.y+=ev.clientY-e.lastY;e.lastX=ev.clientX;e.lastY=ev.clientY;applyProfilePhotoTransform();
}
function photoPointerUp(){if(profilePhotoEditor)profilePhotoEditor.dragging=false;}
function centerProfilePhoto(){
 if(!profilePhotoEditor)return;
 profilePhotoEditor.x=0;profilePhotoEditor.y=0;
 applyProfilePhotoTransform();
}

function cropProfilePhotoToSquare(){
 const e=profilePhotoEditor,stage=document.getElementById("photoStage");
 if(!e||!stage)throw new Error("Choisis d'abord une photo.");
 const img=e.img;
 const stageW=stage.clientWidth,stageH=stage.clientHeight;
 const crop=Math.min(stageW,stageH)*0.78;
 const scale=e.baseScale*e.scale;
 const displayedW=img.naturalWidth*scale,displayedH=img.naturalHeight*scale;
 const imageLeft=(stageW-displayedW)/2+e.x;
 const imageTop=(stageH-displayedH)/2+e.y;
 const cropLeft=(stageW-crop)/2;
 const cropTop=(stageH-crop)/2;
 let sx=(cropLeft-imageLeft)/scale;
 let sy=(cropTop-imageTop)/scale;
 let sw=crop/scale;
 // Le zoom de base garantit que la zone de recadrage est couverte.
 sx=Math.max(0,Math.min(img.naturalWidth-sw,sx));
 sy=Math.max(0,Math.min(img.naturalHeight-sw,sy));
 sw=Math.min(sw,img.naturalWidth,img.naturalHeight);
 const canvas=document.createElement("canvas");
 canvas.width=800;canvas.height=800;
 const ctx=canvas.getContext("2d");
 ctx.imageSmoothingEnabled=true;
 ctx.imageSmoothingQuality="high";
 ctx.clearRect(0,0,800,800);
 ctx.save();ctx.beginPath();ctx.arc(400,400,400,0,Math.PI*2);ctx.clip();
 ctx.drawImage(img,sx,sy,sw,sw,0,0,800,800);
 ctx.restore();
 return new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.92));
}
async function saveCroppedProfilePhoto(){
 if(!profilePhotoEditor){alert("Choisis une photo et ajuste-la d'abord.");return;}
 if(!state.userId||!state.token){alert("Session BuSAF invalide. Reconnecte-toi.");return;}
 const btn=document.querySelector("#modalbox .btn");if(btn){btn.disabled=true;btn.textContent="ENREGISTREMENT...";}
 try{
   const blob=await cropProfilePhotoToSquare();
   if(!blob)throw new Error("Impossible de préparer la photo recadrée.");
   const path=`${state.userId}/avatar-${Date.now()}.jpg`;
   const uploadResponse=await fetch(`${SUPABASE_URL}/storage/v1/object/profils/${path}`,{
     method:"POST",headers:{"apikey":SUPABASE_KEY,"Authorization":"Bearer "+state.token,"Content-Type":"image/jpeg","x-upsert":"true"},body:blob
   });
   const uploadText=await uploadResponse.text();let uploadData={};try{uploadData=uploadText?JSON.parse(uploadText):{};}catch(_){}
   if(!uploadResponse.ok)throw new Error(uploadData.message||uploadData.error||uploadText||"Impossible d'envoyer la photo.");
   const publicUrl=`${SUPABASE_URL}/storage/v1/object/public/profils/${path}`;
   await api(`/rest/v1/profils_busaf?user_id=eq.${encodeURIComponent(state.userId)}`,{method:"PATCH",headers:{"Prefer":"return=minimal"},body:JSON.stringify({photo_url:publicUrl})});
   if(state.profile)state.profile.photo_url=publicUrl;
   window.removeEventListener("pointermove",photoPointerMove);window.removeEventListener("pointerup",photoPointerUp);profilePhotoEditor=null;
   closeModal();saveState();render();
   openModal("✅ Photo enregistrée",`<div class="notice success">Ta photo de profil a été recadrée et enregistrée avec succès.</div><button class="btn" onclick="closeModal();setScreen('account')">OK</button>`);
 }catch(e){
   if(btn){btn.disabled=false;btn.textContent="✅ ENREGISTRER LA PHOTO";}
   alert("❌ "+(e.message||"Erreur lors de l'enregistrement."));
 }
}

function memberAccount(){
 const profile=state.profile||{};
 const fullName=profile.nom_complet||"Membre BuSAF";
 const role=isFounder()?"Fondateur BuSAF":(profile.role||"Membre");
 const code=profile.code_parrain||"—";
 const initials=String(fullName).trim().split(/\\s+/).slice(0,2).map(x=>x.charAt(0)).join("").toUpperCase()||"M";
 return page("👤 Mon Profil",`
   <section class="profile-dashboard">
     <div class="profile-cover">
       <div class="profile-cover-top"><span class="profile-status"><i></i> COMPTE BuSAF</span><span class="profile-role">${isFounder()?"👑 FONDATEUR":"🌱 MEMBRE"}</span></div>
       <div class="profile-identity">
         <div class="profile-avatar" onclick="openProfilePhotoForm()" role="button" aria-label="Modifier la photo">${profile.photo_url?profilePhotoHtml():`<span>${esc(initials)}</span>`}<b>📷</b></div>
         <div class="profile-identity-text"><h2>${esc(fullName)}</h2><p>${esc(role)}</p><small>${esc(state.email||"Adresse e-mail non disponible")}</small></div>
       </div>
       <button class="profile-edit-cover" onclick="editProfile()">✏️ Modifier le profil</button>
     </div>
     <div class="profile-summary-grid">
       <div class="profile-summary-card"><span>📱</span><small>Téléphone</small><strong>${esc(profile.telephone||"À renseigner")}</strong></div>
       <div class="profile-summary-card"><span>🌍</span><small>Pays</small><strong>${esc(profile.pays?countryFlag(profile.pays)+" "+profile.pays:"À renseigner")}</strong></div>
       <div class="profile-summary-card"><span>📍</span><small>Ville</small><strong>${esc(profile.Ville||"À renseigner")}</strong></div>
       <div class="profile-summary-card busaf-visible-referral-code"><span>🔑</span><small>MON CODE PARRAIN</small><strong>${esc(invitationCode())}</strong><button type="button" onclick="copyInvitation('code')">📋 COPIER MON CODE</button></div>
     </div>
     <div class="profile-section-card">
       <div class="profile-section-heading"><span>🧾</span><div><h3>Mes informations</h3><p>Les informations liées à ton compte BuSAF.</p></div></div>
       <div class="profile-detail-row"><span>Nom complet</span><strong>${esc(fullName)}</strong></div>
       <div class="profile-detail-row"><span>E-mail de connexion</span><strong class="profile-email">${esc(state.email||"—")}</strong></div>
       <div class="profile-detail-row"><span>Téléphone</span><strong>${esc(profile.telephone||"Non renseigné")}</strong></div>
       <div class="profile-detail-row"><span>Pays de résidence</span><strong>${esc(profile.pays?countryFlag(profile.pays)+" "+profile.pays:"Non renseigné")}</strong></div>
       <div class="profile-detail-row"><span>Ville</span><strong>${esc(profile.Ville||"Non renseignée")}</strong></div>
       <div class="profile-detail-row"><span>Statut</span><strong>${esc(role)}</strong></div>
     </div>
     ${isFounder()?'<div class="notice success"><strong>👑 Espace Fondateur</strong><br>Ce compte dispose des accès de gestion du Marché BuSAF.</div>':""}
     <div class="profile-section-card">
       <div class="profile-section-heading"><span>🤝</span><div><h3>Mon parrainage</h3><p>Ton code personnel pour rattacher tes invitations.</p></div></div>
       <div class="profile-code-box"><span>CODE PARRAIN</span><strong>${esc(code)}</strong><button onclick="copyInvitation('code')">📋 COPIER LE CODE</button></div>
       <button class="btn alt" onclick="setScreen('invites')">👥 Voir mes invités</button>
     </div>
     <h3 class="profile-actions-title">Gérer mon espace</h3>
     <div class="profile-actions-grid">
       <button class="profile-action-card" onclick="editProfile()"><span>✏️</span><b>Modifier mes infos</b><small>Nom, téléphone et ville</small></button>
       <button class="profile-action-card" onclick="openProfilePhotoForm()"><span>📸</span><b>Ma photo</b><small>Ajouter ou recadrer</small></button>
       <button class="profile-action-card" onclick="setScreen('money')"><span>💳</span><b>Portefeuille</b><small>Dépôts et retraits</small></button>
       <button class="profile-action-card" onclick="setScreen('notifications')"><span>🔔</span><b>Notifications</b><small>Messages BuSAF</small></button>
       <button class="profile-action-card" onclick="setScreen('settings')"><span>🛡️</span><b>Paramètres et sécurité</b><small>Mot de passe et session</small></button>
       <button class="profile-action-card" onclick="setScreen('help')"><span>❓</span><b>Aide et assistance</b><small>Obtenir de l'aide</small></button>
     </div>
     <button class="btn red profile-logout" onclick="confirmLogout()">🚪 DÉCONNEXION</button>
   </section>
 `);
}

function editProfile(){
 const pays=String(state.profile?.pays||"");
 const countries=["Burkina Faso","Bénin","Côte d’Ivoire","Ghana","Guinée","Mali","Niger","Nigeria","Sénégal","Togo","Cameroun","Tchad","République démocratique du Congo","République du Congo","Gabon","Mauritanie","Guinée-Bissau","Gambie","Liberia","Sierra Leone","Afrique du Sud","Algérie","Maroc","Tunisie","Égypte","France","Belgique","Canada","États-Unis","Royaume-Uni","Allemagne","Italie","Espagne","Arabie saoudite","Émirats arabes unis","Chine","Inde","Autre pays"];
 openModal("✏️ Modifier mon profil",`
   <div class="profile-edit-form">
    <label>Nom complet</label><input id="epName" autocomplete="name" value="${esc(state.profile?.nom_complet||"")}">
    <label>Téléphone</label><input id="epTel" type="tel" autocomplete="tel" value="${esc(state.profile?.telephone||"")}">
    <label>Pays de résidence</label><select id="epCountry"><option value="">Sélectionner le pays</option>${countries.map(c=>`<option value="${esc(c)}" ${pays===c?"selected":""}>${countryFlag(c)} ${esc(c)}</option>`).join("")}</select>
    <label>Ville</label><input id="epCity" value="${esc(state.profile?.Ville||"")}">
    <button class="btn" onclick="saveProfile()">ENREGISTRER MES INFORMATIONS</button>
    <button class="btn alt" onclick="closeModal()">ANNULER</button>
   </div>
 `);
}

async function saveProfile(){
 if(!state.profile||!state.userId||!state.token){alert("Session BuSAF invalide.");return;}
 const nom=document.getElementById("epName")?.value.trim();
 const tel=document.getElementById("epTel")?.value.trim();
 const ville=document.getElementById("epCity")?.value.trim();
 const pays=document.getElementById("epCountry")?.value.trim()||"";
 if(!nom){alert("Le nom complet est obligatoire.");return;}
 const btn=document.querySelector('#modalbox button[onclick^="saveProfile"]');
 if(btn){btn.disabled=true;btn.textContent="ENREGISTREMENT…";}
 try{
   // Demander la ligne modifiée : un PATCH vide (RLS ou filtre) ne doit pas être annoncé comme réussi.
   const rows=await api(`/rest/v1/profils_busaf?user_id=eq.${encodeURIComponent(state.userId)}&select=id,user_id,nom_complet,telephone,pays,Ville,role,parrain_id,code_parrain,photo_url`,{
     method:"PATCH",
     headers:{"Prefer":"return=representation"},
     body:JSON.stringify({nom_complet:nom,telephone:tel,pays,Ville:ville})
   });
   const saved=Array.isArray(rows)?rows[0]:null;
   if(!saved?.id)throw new Error("Supabase n’a confirmé aucune ligne modifiée. Vérifie les droits du profil avant de réessayer.");
   state.profile={...state.profile,...saved};
   closeModal();
   saveState();
   render();
   addNotification("👤 Profil","Ton profil BuSAF a été mis à jour.","profile");
 }catch(e){
   if(btn){btn.disabled=false;btn.textContent="ENREGISTRER MES INFORMATIONS";}
   alert("❌ Enregistrement non confirmé : "+e.message);
 }
}

function memberProfits(){
 return page("💰 Mes Bénéfices",`
 <div class="profit-cards">
  <div class="profit-card profit-market"><span class="profit-label">💰 Bénéfices vendeur par produit</span><strong id="memberSellerProfit">Chargement…</strong></div>
  <div class="profit-card profit-boutique"><span class="profit-label">🤝 Commissions directes (7 %)</span><strong id="memberReferralCommission">Chargement…</strong></div>
  <div class="profit-card profit-sales"><span class="profit-label">👛 Solde portefeuille confirmé</span><strong id="memberWalletBalance">Chargement…</strong></div>
 </div>
 <div id="memberProfitMessage" class="small">Montants calculés à partir des opérations confirmées dans Supabase.</div>
 <div class="profit-actions">
  <button class="btn deposit-action" onclick="setScreen('money')">💙 DÉPÔT</button>
  <button class="btn withdraw-action" onclick="setScreen('money')">🔴 RETRAIT</button>
  <button class="btn commission-action" onclick="setScreen('commissions')">🤝 MES COMMISSIONS</button>
 </div>
 <button class="btn alt" onclick="loadMemberProfits()">🔄 ACTUALISER</button>`);
}
async function loadMemberProfits(){
 const sellerEl=document.getElementById('memberSellerProfit'),referralEl=document.getElementById('memberReferralCommission'),walletEl=document.getElementById('memberWalletBalance'),message=document.getElementById('memberProfitMessage');
 if(!sellerEl||!referralEl||!walletEl)return;
 if(!state.profile?.id||!state.token){message.textContent='Connecte-toi pour consulter tes montants.';return;}
 try{
  const [commissions,balanceResult]=await Promise.all([
   api('/rest/v1/busaf_commissions?select=type_commission,montant,statut&beneficiaire_id=eq.'+encodeURIComponent(state.profile.id)+'&limit=500',{timeoutMs:15000}),
   api('/rest/v1/rpc/busaf_solde_compte_fondateur',{method:'POST',body:JSON.stringify({p_profil_id:state.profile.id,p_compte:'Compte Marché'}),timeoutMs:12000})
  ]);
  const confirmed=(Array.isArray(commissions)?commissions:[]).filter(x=>x.statut==='confirmee');
  const seller=confirmed.filter(x=>(x.type_commission==='benefice_vendeur_12'||x.type_commission==='benefice_vendeur_40'||x.type_commission==='benefice_vendeur_promo'||x.type_commission==='benefice_vendeur_produit')).reduce((n,x)=>n+Number(x.montant||0),0);
  const referral=confirmed.filter(x=>x.type_commission==='parrain_direct_7').reduce((n,x)=>n+Number(x.montant||0),0);
  const balance=Number(balanceResult);
  if(!Number.isFinite(balance))throw new Error('Solde du portefeuille invalide.');
  sellerEl.textContent=money(seller)+' FCFA';referralEl.textContent=money(referral)+' FCFA';walletEl.textContent=money(Math.max(0,balance))+' FCFA';
  message.textContent='Commissions et solde confirmés synchronisés depuis Supabase.';
 }catch(e){message.textContent='Chargement impossible : '+(e.message||'Erreur Supabase');}
}

function memberCommissions(){return page("🤝 Mes Commissions",`<div id="memberCommissionSummary"><div class="empty">Chargement de tes commissions réelles…</div></div><div id="memberCommissionRows"></div><div class="rule"><h3>Règle BuSAF</h3><p>Le parrain direct reçoit 7 % après le premier achat confirmé et sur les reventes validées de ses invités directs. Aucun niveau indirect n'est commissionné.</p></div><button class="btn alt" onclick="loadMemberCommissions()">🔄 ACTUALISER</button><button class="btn" onclick="setScreen('profits')">VOIR MES BÉNÉFICES</button>`);}
async function loadMemberCommissions(){
 const summary=document.getElementById("memberCommissionSummary"),rowsBox=document.getElementById("memberCommissionRows");
 if(!summary||!rowsBox)return;
 if(!state.profile?.id||!state.token){summary.innerHTML='<div class="notice warning">Connecte-toi pour consulter tes commissions.</div>';return;}
 summary.innerHTML='<div class="empty">Chargement depuis Supabase…</div>';
 try{
  const rows=await api('/rest/v1/busaf_commissions?select=id,type_commission,taux,montant,statut,vente_id,revente_id,created_at&beneficiaire_id=eq.'+encodeURIComponent(state.profile.id)+'&order=created_at.desc&limit=100',{timeoutMs:15000});
  const confirmed=(Array.isArray(rows)?rows:[]).filter(x=>x.statut==='confirmee');
  const referral=confirmed.filter(x=>x.type_commission==='parrain_direct_7').reduce((n,x)=>n+Number(x.montant||0),0);
  const seller=confirmed.filter(x=>(x.type_commission==='benefice_vendeur_12'||x.type_commission==='benefice_vendeur_40'||x.type_commission==='benefice_vendeur_promo'||x.type_commission==='benefice_vendeur_produit')).reduce((n,x)=>n+Number(x.montant||0),0);
  summary.innerHTML='<div class="statgrid"><div class="stat">Commissions parrain direct<strong>'+money(referral)+' FCFA</strong></div><div class="stat">Bénéfices vendeur<strong>'+money(seller)+' FCFA</strong></div></div>';
  rowsBox.innerHTML=confirmed.length?'<h3 class="section-title">Historique confirmé</h3><div class="list">'+confirmed.map(x=>'<li><strong>'+(x.type_commission==='parrain_direct_7'?'🤝 Parrain direct (7 %)':(x.type_commission==='benefice_vendeur_40'?'💰 Bénéfice vendeur (40 %)':(x.type_commission==='benefice_vendeur_promo'?'🎉 Bénéfice promotionnel ('+Number(x.taux||0)+' %)':'💰 Bénéfice vendeur ('+Number(x.taux||40)+' %)')))+'</strong><br>'+money(x.montant)+' FCFA<br><small>'+esc(x.created_at||'')+'</small></li>').join('')+'</div>':'<div class="empty">Aucune commission confirmée pour le moment. Elles apparaîtront automatiquement après confirmation du paiement.</div>';
 }catch(e){
  summary.innerHTML='<div class="notice error">Chargement des commissions impossible : '+esc(e.message||'Erreur Supabase')+'</div>';
  rowsBox.innerHTML='';
 }
}
function memberPartner(){return page("⭐ Progression Partner",`<div class="statgrid"><div class="stat">Ventes ce mois<strong id="partnerMonthCount">Chargement…</strong></div><div class="stat">Ventes totales<strong id="partnerTotalCount">Chargement…</strong></div></div><div class="progress"><i id="partnerProgressBar" style="width:0%"></i></div><div id="partnerProgressMessage" class="small">Vérification des ventes confirmées dans Supabase…</div><div class="rule"><h3>Condition</h3><p>10 ventes validées du Marché BuSAF dans un même mois. Les ventes non confirmées ne comptent pas.</p></div><button class="btn alt" onclick="loadMemberSalesProgress()">🔄 ACTUALISER</button><button class="btn alt" onclick="setScreen('profits')">VOIR MES BÉNÉFICES</button>`);}

function member100Goal(){return page("🏆 Objectif 100 ventes",`<div class="rule"><h3>Prime de progression BuSAF</h3><p>Objectif : 100 ventes validées au total. Lorsque le seuil est atteint et confirmé, la récompense prévue est de 25 000 FCFA par mois pendant 3 mois.</p><div class="statgrid"><div class="stat">Ventes validées<strong id="member100Progress">Chargement…</strong></div><div class="stat">Objectif<strong>100</strong></div></div><div class="progress"><i id="member100ProgressBar" style="width:0%"></i></div><p id="member100ProgressText" class="small">Vérification des ventes confirmées dans Supabase…</p><p class="small">Seules les ventes confirmées par le serveur sont comptabilisées. Une commande en attente ou expirée ne compte pas.</p></div><button class="btn alt" onclick="loadMemberSalesProgress()">↻ ACTUALISER MA PROGRESSION</button><button class="btn alt" onclick="setScreen('certificates')">🏅 VOIR MES ATTESTATIONS</button><button class="btn alt" onclick="setScreen('benefits')">← RETOUR AUX AVANTAGES</button>`);}
function memberAdvantages(){return page("🎁 Avantages des membres",`<div class="rule"><h3>⭐ 10 ventes dans le même mois</h3><p>10 ventes validées du Marché BuSAF dans le même mois → statut Partner.</p><button class="btn alt" onclick="setScreen('partner')">PROGRESSION PARTNER</button></div><div class="rule"><h3>🏆 100 ventes</h3><p>100 ventes validées → 25 000 FCFA par mois pendant 3 mois.</p><button class="btn alt" onclick="setScreen('bonus100')">OBJECTIF 100 VENTES</button></div><div class="rule"><h3>💰 Revente</h3><p>Le vendeur reçoit ${Number(state.benefitRate||40)} % sur chaque revente validée ; son parrain direct reçoit 7 % après son premier achat confirmé et sur ses reventes validées.</p></div>`);}
async function loadMemberWalletBalance(){
 if(!state.profile?.id||!state.token)return;
 const targets=['memberWalletBalanceHome','memberWalletBalanceMini','memberWalletBalancePage'];
 const apply=value=>targets.forEach(id=>{const el=document.getElementById(id);if(el)el.textContent=money(value)+' FCFA';});
 const profileId=state.profile.id;
 const cached=window.__busafWalletBalanceCache;
 if(cached&&cached.profileId===profileId&&Date.now()-cached.at<20000){state.marketBalance=cached.balance;apply(cached.balance);return cached.balance;}
 const pending=window.__busafWalletBalancePromise;
 if(pending&&pending.profileId===profileId)return pending.promise;
 const task=(async()=>{
  try{
   const result=await api('/rest/v1/rpc/busaf_solde_compte_fondateur',{
    method:'POST',body:JSON.stringify({p_profil_id:state.profile.id,p_compte:'Compte Marché'}),timeoutMs:12000
   });
   if(String(state.profile?.id||'')!==String(profileId))return null;
   const balance=Number(result);
   if(!Number.isFinite(balance))throw new Error('Le serveur a retourné un solde invalide.');
   state.marketBalance=Math.max(0,balance);
   window.__busafWalletBalanceCache={profileId,balance:state.marketBalance,at:Date.now()};
   try{localStorage.setItem('busaf_market_balance',String(state.marketBalance));}catch(_){}
   apply(state.marketBalance);return state.marketBalance;
  }catch(e){
   console.warn('Solde portefeuille membre non synchronisé:',e);
   targets.forEach(id=>{const el=document.getElementById(id);if(el)el.textContent='Indisponible';});
   const pageBalance=document.getElementById('memberWalletBalancePage');if(pageBalance)pageBalance.title='Impossible de vérifier le solde auprès du serveur.';
   return null;
  }
 })();
 window.__busafWalletBalancePromise={profileId,promise:task};
 try{return await task;}finally{if(window.__busafWalletBalancePromise?.promise===task)window.__busafWalletBalancePromise=null;}
}

function memberMoney(){return page("👛 Mon portefeuille",`<section class="wallet-hero"><div class="wallet-hero-top"><span>💼 COMPTE MARCHÉ</span><span class="wallet-live">● DONNÉES DU COMPTE</span></div><small>Solde disponible</small><strong id="memberWalletBalancePage">${money(state.marketBalance)} <i>FCFA</i></strong><p>Ton portefeuille BuSAF centralise tes dépôts, retraits et opérations confirmées.</p></section><div class="wallet-action-grid"><button class="wallet-action wallet-deposit" onclick="openMoneyDeposit()"><span>＋</span><b>Faire un dépôt</b><small>Recharger le compte</small></button><button class="wallet-action wallet-withdraw" onclick="openMoneyWithdraw()"><span>↗</span><b>Demander un retrait</b><small>Recevoir par Mobile Money</small></button></div><div class="wallet-security-note">🔐 <strong>Protection du solde</strong><br>Un dépôt est crédité uniquement après confirmation sécurisée du paiement. Un retrait est soumis à la vérification du solde disponible.</div><section class="wallet-history-panel deposit-history-panel"><div class="wallet-panel-heading"><span>📥</span><div><h3>Historique des dépôts</h3><p>Recharges et paiements entrants</p></div></div><div id="memberDepositHistory"><div class="empty">Chargement des dépôts…</div></div></section><section class="wallet-history-panel withdrawal-history-panel"><div class="wallet-panel-heading"><span>📤</span><div><h3>Historique des retraits</h3><p>Demandes et paiements sortants</p></div></div><div id="memberWithdrawalHistory"><div class="empty">Chargement des retraits…</div></div></section>`);setTimeout(()=>{loadMemberWalletBalance();loadMemberDepositHistory();loadMemberWithdrawalHistory();},0);}
async function loadMemberDepositHistory(){
 const boxId="memberDepositHistory";
 const generation=(window.__busafDepositHistoryGeneration||0)+1;
 window.__busafDepositHistoryGeneration=generation;
 const current=()=>window.__busafDepositHistoryGeneration===generation?document.getElementById(boxId):null;
 const box=current();if(!box)return;
 if(!state.userId||!state.token||!state.profile?.id){box.innerHTML='<div class="empty">Connecte-toi pour consulter tes dépôts.</div>';return;}
 box.innerHTML='<div class="empty">Chargement des dépôts…</div>';
 try{
  const path='/rest/v1/busaf_depots?select=id,montant,operateur,compte,reference,statut,created_at,confirme_le&profil_id=eq.'+encodeURIComponent(state.profile.id)+'&order=created_at.desc&limit=30';
  const rows=await api(path,{method:'GET',timeoutMs:8000});
  const target=current();if(!target)return;
  if(!Array.isArray(rows)||!rows.length){target.innerHTML='<div class="empty">Aucun dépôt enregistré pour ce compte.</div>';return;}
  target.innerHTML=rows.map(r=>{
   const status=String(r.statut||'inconnu').toLowerCase();
   const label=['confirme','confirmé','confirmee','confirmée','paye','payé','payee','payée','success','succeeded'].includes(status)?'CONFIRMÉ':status==='en_attente'?'EN ATTENTE DE PAIEMENT / VALIDATION':['echec','échec','failed','cancelled','annule','annulé'].includes(status)?'ÉCHEC / ANNULÉ':['refuse','refusé'].includes(status)?'REFUSÉ':String(r.statut||'À VÉRIFIER').replace(/_/g,' ').toUpperCase();
   const color=label==='CONFIRMÉ'?'#16733a':['ÉCHEC / ANNULÉ','REFUSÉ'].includes(label)?'#b3261e':'#8a5a00';
   const date=r.created_at?new Date(r.created_at).toLocaleString('fr-FR'):'Date inconnue';
   return '<div class="rule" style="margin:8px 0;border-left:4px solid #16733a"><strong style="color:#16733a">📥 DÉPÔT DEMANDÉ : '+esc(money(Number(r.montant||0)))+'</strong><div>Compte : '+esc(String(r.compte||'Compte non précisé'))+' · '+esc(String(r.operateur||'Opérateur non précisé'))+'</div><div class="small">'+esc(date)+'</div><div style="font-weight:900;color:'+color+';margin-top:5px">STATUT : '+esc(label)+'</div><div class="small">Référence : '+esc(String(r.reference||r.id||'—'))+'</div></div>';
  }).join('');
 }catch(e){
  console.error('Historique des dépôts BuSAF:',e);
  const target=current();if(target)target.innerHTML='<div class="notice error">Chargement des dépôts impossible : '+esc(String(e?.message||'erreur serveur'))+'. Réessaie dans un instant.</div>';
 }
}
async function loadMemberWithdrawalHistory(){
 const boxId="memberWithdrawalHistory";
 const generation=(window.__busafWithdrawalHistoryGeneration||0)+1;
 window.__busafWithdrawalHistoryGeneration=generation;
 const current=()=>window.__busafWithdrawalHistoryGeneration===generation?document.getElementById(boxId):null;
 const box=current();if(!box)return;
 if(!state.userId||!state.token||!state.profile?.id){box.innerHTML='<div class="empty">Connecte-toi pour consulter tes retraits.</div>';return;}
 box.innerHTML='<div class="empty">Chargement des retraits…</div>';
 try{
  const path='/rest/v1/busaf_retraits?select=id,montant,numero_mobile_money,operateur,compte,statut,created_at&profil_id=eq.'+encodeURIComponent(state.profile.id)+'&order=created_at.desc&limit=30';
  const rows=await api(path,{method:'GET',timeoutMs:8000});
  const target=current();if(!target)return;
  if(!Array.isArray(rows)||!rows.length){target.innerHTML='<div class="empty">Aucun retrait enregistré pour ce compte.</div>';return;}
  target.innerHTML=rows.map(r=>{
   const status=String(r.statut||'inconnu').toLowerCase();
   const label=['confirme','payee','payé','paye','success','succeeded'].includes(status)?'PAYÉ':['approuve','approuvé'].includes(status)?'APPROUVÉ — EN ATTENTE DE PAIEMENT':status==='en_attente'?'EN ATTENTE DE VALIDATION':['echec','échec','failed'].includes(status)?'ÉCHEC':['refuse','refusé'].includes(status)?'REFUSÉ':String(r.statut||'À VÉRIFIER').replace(/_/g,' ').toUpperCase();
   const color=label==='PAYÉ'?'#16733a':['REFUSÉ','ÉCHEC'].includes(label)?'#b3261e':'#8a5a00';
   const date=r.created_at?new Date(r.created_at).toLocaleString('fr-FR'):'Date inconnue';
   return '<div class="rule" style="margin:8px 0;border-left:4px solid #b17b42"><strong style="color:#8a633b">📤 RETRAIT DEMANDÉ : '+esc(money(Number(r.montant||0)))+'</strong><div>Vers '+esc(String(r.operateur||'Opérateur'))+' · '+esc(String(r.numero_mobile_money||'Numéro non indiqué'))+'</div><div class="small">'+esc(date)+'</div><div style="font-weight:900;color:'+color+';margin-top:5px">STATUT : '+esc(label)+'</div><div class="small">Référence : '+esc(String(r.id||'—'))+'</div></div>';
  }).join('');
 }catch(e){
  console.error('Historique des retraits BuSAF:',e);
  const target=current();if(target)target.innerHTML='<div class="notice error">Chargement des retraits impossible : '+esc(String(e?.message||'erreur serveur'))+'. Réessaie dans un instant.</div>';
 }
}
function openMoneyDeposit(){openModal("💳 Demande de dépôt",`<label>Compte à créditer</label><select id="depAccount"><option value="Compte Marché">Compte Marché</option></select><label>Montant (FCFA)</label><input id="depAmount" type="number" min="1" step="1" inputmode="numeric" placeholder="Ex. 5000"><label>Opérateur Mobile Money</label><select id="depOperator"><option value="Orange Money">Orange Money</option><option value="Moov Money">Moov Money</option></select><div class="notice warning">Le dépôt sera enregistré en attente. Le compte ne sera crédité qu'après confirmation sécurisée du paiement par le fournisseur.</div><button class="btn" id="depSubmitBtn" onclick="requestMoneyDeposit()">ENREGISTRER LA DEMANDE</button><button class="btn alt" onclick="closeModal()">ANNULER</button>`);}
async function requestMoneyDeposit(){
 const montant=Number(document.getElementById("depAmount")?.value||0);
 const compte=document.getElementById("depAccount")?.value||"Compte Marché";
 const operateur=document.getElementById("depOperator")?.value||"Orange Money";
 if(!Number.isSafeInteger(montant)||montant<=0){alert("Entre un montant entier positif en FCFA.");return;}
 if(!state.userId||!state.token||!state.profile?.id){alert("Ton compte BuSAF n’est pas complètement chargé. Reconnecte-toi puis réessaie.");return;}
 const btn=document.getElementById("depSubmitBtn");
 if(btn){btn.disabled=true;btn.textContent="CONNEXION À E-PAY…";}
 try{
   const response=await fetch(`${SUPABASE_URL}/functions/v1/creer-depot-portefeuille`,{
     method:"POST",
     headers:{"Content-Type":"application/json","apikey":SUPABASE_KEY,"Authorization":"Bearer "+state.token},
     body:JSON.stringify({montant,operateur,compte})
   });
   const raw=await response.text();
   let data={};try{data=raw?JSON.parse(raw):{};}catch{}
   if(!response.ok)throw new Error(data.error||data.message||"E-PAY n’a pas pu préparer le paiement.");
   if(!data.checkout_url)throw new Error("E-PAY n’a pas retourné de véritable page de paiement. Aucun solde n’a été crédité.");
   if(btn){btn.textContent="OUVERTURE DU PAIEMENT…";}
   closeModal();
   window.location.href=data.checkout_url;
 }catch(e){
   console.error("Dépôt E-PAY BuSAF:",e);
   if(btn){btn.disabled=false;btn.textContent="RÉESSAYER AVEC E-PAY";}
   const msg=String(e?.message||e||"Erreur inconnue");
   openModal("❌ PAIEMENT E-PAY NON DISPONIBLE",`<div class="notice error">${esc(msg)}</div><p>Aucun paiement n’a été confirmé et aucun solde n’a été crédité. Réessaie quand la configuration du compte marchand sera prête.</p><button class="btn" onclick="closeModal();openMoneyDeposit()">RÉESSAYER</button><button class="btn alt" onclick="closeModal()">FERMER</button>`);
 }
}
function openMoneyWithdraw(){openModal("💸 Demande de retrait",`<label>Compte à retirer</label><select id="wdAccount"><option value="Compte Marché">Compte Marché</option></select><label>Montant (FCFA)</label><input id="wdAmount" type="number" min="1" step="1" inputmode="numeric" placeholder="Ex. 5000"><label>Opérateur Mobile Money</label><select id="wdOperator"><option value="Orange Money">Orange Money</option><option value="Moov Money">Moov Money</option><option value="Telecel Money">Telecel Money</option><option value="Wave">Wave</option></select><label>Numéro Mobile Money</label><input id="wdPhone" type="tel" maxlength="30" inputmode="tel" placeholder="Numéro de réception"><div class="notice warning">La demande sera vérifiée par le serveur selon ton solde disponible. Le compte ne sera débité qu'après validation du paiement par BuSAF.</div><button class="btn danger" id="wdSubmitBtn" onclick="requestMoneyWithdraw()">ENVOYER LA DEMANDE</button><button class="btn alt" onclick="closeModal()">ANNULER</button>`);}
async function requestMoneyWithdraw(){
 const a=Number(document.getElementById("wdAmount")?.value||0),phone=(document.getElementById("wdPhone")?.value||"").trim(),operator=document.getElementById("wdOperator")?.value||"Orange Money",compte=document.getElementById("wdAccount")?.value||"Compte Marché";
 if(!Number.isInteger(a)||a<=0){alert("Entre un montant entier positif en FCFA.");return;}
 if(phone.length<6||phone.length>30){alert("Entre un numéro Mobile Money valide (6 à 30 caractères).");return;}
 if(!state.userId||!state.token||!state.profile?.id){alert("Ton compte BuSAF n’est pas complètement chargé. Reconnecte-toi puis réessaie.");return;}
 const btn=document.getElementById("wdSubmitBtn");if(btn){btn.disabled=true;btn.textContent="VÉRIFICATION DU SOLDE…";}
 try{
  const result=await api("/rest/v1/rpc/busaf_demander_retrait",{method:"POST",headers:{"Prefer":"return=representation"},body:JSON.stringify({p_montant:a,p_numero_mobile_money:phone,p_operateur:operator,p_compte:compte})});
  const id=typeof result==="string"?result:(Array.isArray(result)?result[0]:result?.id);
  if(!id)throw new Error("Le serveur n’a pas confirmé l’enregistrement de la demande.");
  window.__busafWalletBalanceCache=null;loadMemberWalletBalance();
  closeModal();openModal("✅ Demande de retrait enregistrée",`<div class="notice success">Ta demande de retrait de <strong>${money(a)}</strong> depuis <strong>${esc(compte)}</strong> vers <strong>${esc(operator)}</strong> (${esc(phone)}) a été enregistrée.</div><p>Référence : <strong>${esc(id)}</strong></p><div class="notice warning">Le serveur a vérifié le solde disponible. Aucun argent n’est envoyé automatiquement : le fondateur doit traiter la demande.</div><button class="btn" onclick="closeModal()">OK</button>`);
 }catch(e){
  console.error("Erreur demande retrait BuSAF:",e);if(btn){btn.disabled=false;btn.textContent="RÉESSAYER";}
  let msg=String(e?.message||e||"Erreur inconnue");if(/Solde insuffisant/i.test(msg))msg="Solde disponible insuffisant pour ce retrait.";else if(/Connexion requise/i.test(msg))msg="Reconnecte-toi à BuSAF avant de demander un retrait.";else if(/Profil BuSAF introuvable/i.test(msg))msg="Le profil BuSAF associé à ta connexion est introuvable.";
  openModal("❌ RETRAIT NON ENREGISTRÉ",`<div class="notice error">${esc(msg)}</div><p>Aucun retrait n’a été confirmé par le serveur.</p><button class="btn" onclick="closeModal();openMoneyWithdraw()">RÉESSAYER</button><button class="btn alt" onclick="closeModal()">FERMER</button>`);
 }
}

function sellFromStock(productId){
 const item=state.marketStockItems.find(x=>String(x.productId)===String(productId));
 if(!item||item.qty<1){alert("Ce produit n'est plus disponible dans ton Stock BuSAF.");return;}
 openModal("💰 Revendre",`<div class="rule"><h3>${esc(item.emoji||"🛒")} ${esc(item.name)}</h3><p>Quantité disponible : <strong>${item.qty}</strong></p><p>Prix de référence : <strong>${money(item.price)}</strong></p></div><label>Quantité à revendre</label><input id="sellQty" type="number" min="1" max="${item.qty}" value="1"><div class="notice warning">La quantité ne sera retirée du stock qu'après confirmation.</div><button class="btn" onclick="confirmStockSale('${String(productId).replace(/'/g,"\'")}')">CONFIRMER LA REVENTE</button><button class="btn alt" onclick="closeModal()">ANNULER</button>`);
}
function confirmStockSale(productId,inputId){
 const item=state.marketStockItems.find(x=>String(x.productId)===String(productId));
 const qty=Math.floor(Number(document.getElementById(inputId||"sellQty")?.value||0));
 if(!item||qty<1||qty>item.qty){alert("Quantité invalide.");return;}
 openModal("Confirmer la vente",`<div class="rule"><strong>${esc(item.name)}</strong><br>Quantité : ${qty}<br>Total : ${money(item.price*qty)}</div><label>Nom du client</label><input id="stockCustomer"><label>Mode de paiement</label><select id="stockPayment"><option>Orange Money</option><option>Wave</option><option>Moov Money</option><option>Telecel Money</option><option>Autre</option></select><button class="btn" onclick="finalizeStockSale('${String(productId).replace(/'/g,"\\\'")}',${qty})">VALIDER LA VENTE</button><button class="btn alt" onclick="closeModal()">ANNULER</button>`);
}
async function finalizeStockSale(productId,qty){
 if(!(await busafRequireTraining()))return;
 const item=state.marketStockItems.find(x=>String(x.productId)===String(productId));
 const customer=document.getElementById("stockCustomer")?.value.trim();
 const pm=document.getElementById("stockPayment")?.value;
 if(!item||!customer){alert("Nom du client obligatoire.");return;}
 const btn=document.querySelector('#modalbox button[onclick^="finalizeStockSale"]');
 if(btn){btn.disabled=true;btn.textContent="ENREGISTREMENT…";}
 try{
  const result=await api('/rest/v1/rpc/busaf_demander_revente',{method:'POST',body:JSON.stringify({p_produit_id:productId,p_quantite:qty,p_nom_client:customer,p_moyen_paiement:pm}),timeoutMs:15000});
  closeModal();
  openModal("⏳ Revente en attente",`<div class="notice success">La demande de revente est enregistrée dans Supabase.</div><div class="rule">Référence : <strong>${esc(result?.reference||result?.id||"Enregistrée")}</strong><br>Montant : <strong>${money(result?.montant||item.price*qty)} FCFA</strong><br>Statut : <strong>En attente de confirmation</strong></div><div class="notice warning">Le dépôt ne sera diminué qu'après confirmation par le fondateur. Aucun bénéfice n'est crédité avant cette validation.</div><button class="btn" onclick="closeModal();setScreen('stockMarket')">RETOUR AU DÉPÔT</button>`);
 }catch(e){
  if(btn){btn.disabled=false;btn.textContent="VALIDER LA VENTE";}
  openModal("❌ Revente non enregistrée",`<div class="notice error">${esc(e.message||"Impossible d'enregistrer la revente.")}</div><button class="btn" onclick="closeModal()">OK</button>`);
 }
}

async function loadMarketDepot(){
 if(!state.profile?.id||!state.token)return;
 state.marketDepotError="";
 try{
  const rows=await api('/rest/v1/busaf_depot_vente?select=produit_id,quantite,produits(nom,prix,benefice_vendeur_fcfa,image_url,type_produit)&proprietaire_id=eq.'+encodeURIComponent(state.profile.id)+'&order=updated_at.desc');
  if(!Array.isArray(rows))throw new Error('Réponse du dépôt invalide.');
  state.marketStockItems=rows.map(row=>({
   productId:String(row.produit_id),name:row.produits?.nom||'Produit BuSAF',emoji:'📦',
   price:Number(row.produits?.prix||0),benefit:Number(row.produits?.benefice_vendeur_fcfa??(Number(row.produits?.prix||0)*Number(state.benefitRate||40)/100)),qty:Number(row.quantite||0),
   image:row.produits?.image_url||'',type:row.produits?.type_produit||''
  })).filter(x=>x.qty>0);
  state.marketStock=state.marketStockItems.reduce((sum,x)=>sum+x.qty,0);
  state.marketDepotError="";
  saveState();
 }catch(e){
  console.warn('Chargement du dépôt de vente BuSAF:',e);
  state.marketDepotError=e.message||'Le dépôt de vente est indisponible.';
  state.marketStockItems=[];state.marketStock=0;saveState();
 }
}

async function loadMemberResales(){
 const el=document.getElementById('memberResalesList');
 if(!el||!state.profile?.id)return;
 try{
  const rows=await api('/rest/v1/busaf_reventes?select=id,reference,produit_id,quantite,nom_client,montant,statut,created_at&vendeur_id=eq.'+encodeURIComponent(state.profile.id)+'&order=created_at.desc&limit=30');
  const items=Array.isArray(rows)?rows:[];
  el.innerHTML=items.length?items.map(r=>{
   const product=(state.marketCatalog||[]).find(p=>String(p.id)===String(r.produit_id));
   const status=r.statut==='confirmee'?'Confirmée':r.statut==='refusee'?'Refusée':'En attente';
   return `<div class="rule"><strong>${esc(product?.nom||'Produit BuSAF')}</strong><br>Quantité : ${Number(r.quantite||0)} · ${money(r.montant)} FCFA<br>Client : ${esc(r.nom_client)}<br>Statut : <strong>${status}</strong><br><span class="small">${esc(r.reference||'')}</span></div>`;
  }).join(''):'<div class="empty">Aucune revente enregistrée pour le moment.</div>';
 }catch(e){el.innerHTML='<div class="notice error">'+esc(e.message||'Historique indisponible')+'</div>';}
}
function memberStockMarket(){
 const items=Array.isArray(state.marketStockItems)?state.marketStockItems.filter(x=>Number(x.qty)>0):[];
 const content=state.marketDepotError
  ?'<div class="notice error">Stock non vérifié auprès du serveur : '+esc(state.marketDepotError)+'. Réessaie lorsque la connexion sera rétablie.</div>'
  :items.length
   ?'<div class="busaf-stock-grid">'+items.map((x,index)=>{
      const inputId='sellQty'+index;
       const productId=String(x.productId||'').replace(/[^a-f0-9-]/gi,'');
      return '<article class="busaf-stock-card"><div class="busaf-stock-card-head"><span class="busaf-stock-icon">'+esc(x.emoji||'📦')+'</span><span class="busaf-stock-available">Disponible</span></div><h3>'+esc(x.name)+'</h3><div class="busaf-stock-metrics"><div><small>Quantité en stock</small><strong>'+Number(x.qty)+'</strong></div><div><small>Prix de référence</small><strong>'+money(x.price)+' FCFA</strong></div><div><small>Bénéfice / unité</small><strong>+'+money(x.benefit)+'</strong></div></div><button class="btn alt" onclick="shareMarketProduct(\''+productId+'\')">📲 PARTAGER LE PRODUIT</button><label for="'+inputId+'">Quantité à revendre</label><input id="'+inputId+'" type="number" min="1" max="'+Number(x.qty)+'" value="1"><button class="btn" onclick="confirmStockSale(\''+productId+'\',\''+inputId+'\')">ENREGISTRER UNE REVENTE</button></article>';
    }).join('')+'</div>'
   :'<div class="busaf-stock-empty"><span>📦</span><h3>Ton dépôt est encore vide</h3><p>Achète un produit numérique sur le Marché BuSAF. Après confirmation du paiement, il apparaîtra ici et tu pourras le proposer à tes clients.</p><button class="btn" onclick="setScreen(\'market\')">DÉCOUVRIR LE MARCHÉ</button></div>';
 return page("BUSAF RESELLER",'<div class="busaf-stock-page"><header class="busaf-stock-intro"><span>ESPACE REVENDEUR</span><h2>BUSAF RESELLER</h2><p>Gère les produits numériques achetés et confirmés, tes reventes et tes bénéfices.</p><div class="busaf-stock-total"><small>Unités disponibles</small><strong>'+Number(state.marketStock||0)+'</strong></div></header><div class="busaf-stock-note">🔒 Seuls les achats confirmés sont ajoutés au dépôt. Une revente reste en attente jusqu’à sa validation par le fondateur.</div><section class="busaf-stock-items"><div class="busaf-stock-section-title"><h3>Mes produits disponibles</h3><span>'+items.length+' produit(s)</span></div>'+content+'</section><section class="rule busaf-stock-history"><div class="busaf-stock-section-title"><h3>📋 Historique de mes reventes</h3></div><div id="memberResalesList">Chargement de tes reventes…</div><button class="btn alt" onclick="loadMemberResales()">↻ ACTUALISER L’HISTORIQUE</button></section></div>');
}

async function shareMarketProduct(productId){
 if(!(await busafRequireTraining()))return;
 const p=(state.marketCatalog||[]).find(x=>String(x.id)===String(productId));
 if(!p){openModal('Produit indisponible','<div class="notice warning">Recharge le Marché pour partager ce produit.</div>');return;}
 if(!canInvite()){openModal('Connexion requise','<div class="notice warning">Connecte-toi pour partager un produit avec ton code de parrainage.</div><button class="btn" onclick="closeModal();setScreen(\'login\')">SE CONNECTER</button>');return;}
 const link=location.origin+location.pathname+'#signup?invite='+encodeURIComponent(invitationCode())+'&product='+encodeURIComponent(productId);
 const message='Découvre ce produit sur BuSAF : '+(p.nom||'Produit')+' — '+money(Number(p.prix||0))+' FCFA\nCrée ton compte avec mon invitation :\n'+link;
 if(navigator.share){navigator.share({title:'Produit BuSAF',text:message}).catch(e=>{if(e.name!=="AbortError")openModal('Partager le produit',`<textarea readonly>${esc(message)}</textarea><button class="btn" onclick="copyBuSAFText()">COPIER LE LIEN</button>`);});return;}
 openModal('Partager le produit',`<textarea id="busafShareText" readonly>${esc(message)}</textarea><button class="btn" onclick="copyBuSAFText()">COPIER LE LIEN</button><button class="btn alt" onclick="closeModal()">FERMER</button>`);
}
async function copyBuSAFText(){
 const value=document.getElementById("busafShareText")?.value||"";
 try{await navigator.clipboard.writeText(value);openModal("Lien copié",'<div class="notice success">Le lien de partage est copié.</div><button class="btn" onclick="closeModal()">OK</button>');}
 catch(e){openModal("Copie manuelle",`<textarea readonly>${esc(value)}</textarea><button class="btn" onclick="closeModal()">FERMER</button>`);}
}

function memberStockBoutique(){
 const realProducts=filterRealProducts(state.boutiqueProducts);
 state.boutiqueProducts=realProducts;
 saveState();
 return page("🏷️ Stock Boutique",`<div class="stat">Produits<strong>${realProducts.length}</strong></div><div class="notice">Stock séparé du Marché BuSAF.</div>${realProducts.length?`<ul class="list">${realProducts.map((p,i)=>`<li><strong>${esc(p.name)}</strong><br>${money(p.price)}<br>${esc(p.description||"")}<button class="btn" onclick="openBoutiqueSale(${i})">VENDRE</button></li>`).join("")}</ul>`:`<div class="empty">Aucun produit. Ajoute d'abord un produit dans Ma Boutique.</div>`}<button class="btn" onclick="setScreen('boutique')">GÉRER MA BOUTIQUE</button>`);
}

function memberMeetings(){const list=state.meetings.length?`<ul class="list">${state.meetings.map((x,i)=>`<li><strong>${esc(x.type)}</strong><br>${esc(x.date)} à ${esc(x.time)}<br><span class="small">${esc(x.status||"Prévue")}</span><button class="btn" onclick="joinMeeting(${i})">🎥 REJOINDRE EN DIRECT</button></li>`).join("")}</ul>`:`<div class="empty">Aucune réunion programmée.</div>`;return page("🎥 Réunions",`<div class="rule"><h3>RÉUNION GÉNÉRALE</h3><p>Créée uniquement par le fondateur et visible par les membres connectés.</p></div><div class="rule"><h3>Réunions personnelles</h3><p>Avec tes invités ou clients.</p></div><button class="btn" onclick="createMeeting()">➕ CRÉER UNE RÉUNION</button>${list}`);}
function memberNotifications(){
 const unread=unreadNotificationCount();
 const deleteStyle='display:block;width:100%;min-height:46px;margin-top:9px;padding:12px 14px;border:0;border-radius:12px;background:#b3261e;color:#fff;font-size:14px;font-weight:900;text-align:center;box-shadow:0 3px 8px rgba(179,38,30,.22)';
 return page("🔔 Notifications",`<div class="statgrid"><div class="stat">Non lues<strong style="color:#ff2020">${unread}</strong></div><div class="stat">Total<strong>${state.notifications.length}</strong></div></div><div class="notice">Pour effacer une notification, utilise le bouton rouge sous son message. Tu peux aussi tout effacer avec le bouton rouge en bas.</div>${state.notifications.length?`<ul class="list">${state.notifications.map((n,i)=>`<li style="opacity:1;border-left:4px solid ${n.read?'#a7b8ac':'#ff2020'}"><strong>${!n.read?'🆕 ':''}${esc(n.title)}</strong><br>${esc(n.text)}<br><span class="small">${esc(n.date||"")}</span>${!n.read?`<button type="button" style="display:block;width:100%;min-height:42px;margin-top:9px;padding:10px;border:1px solid #087a38;border-radius:10px;background:#e6f4ea;color:#087a38;font-weight:900" onclick="readNotification(${i})">✓ MARQUER COMME LUE</button>`:""}<button type="button" style="${deleteStyle}" onclick="deleteNotification(${i})">🗑️ SUPPRIMER CETTE NOTIFICATION</button></li>`).join("")}</ul>`:`<div class="empty">Aucune notification à supprimer.</div>`}${unread?`<button class="btn" onclick="readAllNotifications()">TOUT MARQUER COMME LU</button>`:""}${state.notifications.length?`<button type="button" style="${deleteStyle};margin-top:16px" onclick="deleteAllNotifications()">🗑️ SUPPRIMER TOUTES LES NOTIFICATIONS</button>`:""}`);
}
function readNotification(i){if(state.notifications[i])state.notifications[i].read=true;saveState();render();}
function readAllNotifications(){state.notifications.forEach(n=>n.read=true);saveState();render();}
function deleteNotification(i){
 const n=state.notifications[i];if(!n)return;
 if(!confirm("Supprimer cette notification ?"))return;
 if(n.serverId){state.dismissedServerNotifications=Array.from(new Set([...(state.dismissedServerNotifications||[]),n.serverId]));}
 state.notifications.splice(i,1);saveState();render();
}
function deleteAllNotifications(){
 if(!state.notifications.length)return;
 if(!confirm("Supprimer définitivement toutes les notifications affichées dans cet espace ?"))return;
 state.notifications.forEach(n=>{if(n.serverId)state.dismissedServerNotifications=Array.from(new Set([...(state.dismissedServerNotifications||[]),n.serverId]));});
 state.notifications=[];saveState();render();
}

function memberRules(){return publicRules();}
function memberHelp(){return page("❓ Aide",`<div class="rule"><h3>👤 Compte</h3><p>Créer, connecter, modifier et déconnecter le compte.</p><button class="btn alt" onclick="setScreen('account')">MON COMPTE</button></div><div class="rule"><h3>🛒 Marché</h3><p>Acheter, revendre directement ou ajouter au Stock BuSAF.</p><button class="btn alt" onclick="setScreen('market')">MARCHÉ</button></div><div class="rule"><h3>📦 Stock BuSAF</h3><p>Les produits achetés et confirmés sont ajoutés automatiquement au stock.</p><button class="btn alt" onclick="setScreen('stockMarket')">MON STOCK</button></div><div class="rule"><h3>👥 Invitations</h3><p>Tout membre connecté peut partager son code ou son lien, sans achat préalable.</p><button class="btn alt" onclick="setScreen('invites')">MES INVITÉS</button></div><div class="rule"><h3>💰 Bénéfices / commissions</h3><p>Consulte les bénéfices vendeur, les commissions et les montants confirmés.</p><button class="btn alt" onclick="setScreen('profits')">BÉNÉFICES</button><button class="btn alt" onclick="setScreen('commissions')">COMMISSIONS</button></div><div class="rule"><h3>⭐ Progression</h3><p>10 ventes dans le mois pour Partner ; ${Number(state.benefitRate||40)} % de bénéfice vendeur sur une revente validée ; 7 % pour le parrain direct ; 100 ventes validées = 25 000 FCFA par mois pendant 3 mois.</p><button class="btn alt" onclick="setScreen('partner')">PARTNER</button><button class="btn alt" onclick="setScreen('memberBenefits')">AVANTAGES</button></div><div class="rule"><h3>💳 Portefeuille</h3><p>Les dépôts et retraits du Compte Marché sont suivis dans ton portefeuille.</p><button class="btn alt" onclick="setScreen('money')">DÉPÔT / RETRAIT</button></div><button class="btn" onclick="setScreen('contact')">CONTACTER BuSAF</button><button class="btn alt" onclick="setScreen('memberSupportRequests')">📨 SUIVRE MES DEMANDES</button>`);}
function busafSessionDeviceLabel(userAgent){
 const ua=String(userAgent||'');
 if(!ua)return 'Appareil / navigateur non identifié';
 const device=/Android/i.test(ua)?'Android':(/iPhone|iPad|iPod/i.test(ua)?'iPhone / iPad':(/Windows/i.test(ua)?'Windows':(/Macintosh|Mac OS/i.test(ua)?'Mac':(/Linux/i.test(ua)?'Linux':'Appareil inconnu'))));
 const browser=/Edg\//i.test(ua)?'Edge':(/Firefox\//i.test(ua)?'Firefox':(/CriOS\//i.test(ua)?'Chrome iOS':(/Chrome\//i.test(ua)?'Chrome':(/Safari\//i.test(ua)?'Safari':'Navigateur non identifié'))));
 return device+' · '+browser;
}
function busafSessionDate(value){const d=value?new Date(value):null;return d&&!Number.isNaN(d.getTime())?d.toLocaleString('fr-FR',{dateStyle:'medium',timeStyle:'short'}):'Date inconnue';}
async function loadMyAuthSessions(){
 if(!state.userId||!state.token||state.authSessionsLoading||state.authSessionsLoaded)return;
 state.authSessionsLoading=true;state.authSessionsError='';
 try{const rows=await api('/rest/v1/rpc/busaf_mes_sessions',{method:'POST',timeoutMs:15000,body:JSON.stringify({})});state.authSessions=Array.isArray(rows)?rows:[];state.authSessionsLoaded=true;}
 catch(e){state.authSessionsError=e.message||'Impossible de charger les sessions.';}
 finally{state.authSessionsLoading=false;if(['settings','founderSettings','privacy'].includes(state.screen))render();}
}
async function disconnectOtherSessions(){
 if(!state.userId||!state.token){alert('Reconnecte-toi pour gérer tes sessions.');return;}
 if(!confirm('Déconnecter tous les autres appareils et navigateurs ? Cet appareil restera connecté.'))return;
 const btn=document.getElementById('busafDisconnectOthers');if(btn){btn.disabled=true;btn.textContent='DÉCONNEXION EN COURS…';}
 try{await api('/auth/v1/logout?scope=others',{method:'POST',timeoutMs:20000,body:JSON.stringify({})});state.authSessionsLoaded=false;state.authSessions=[];await loadMyAuthSessions();alert('Les autres sessions ont été révoquées. Cet appareil reste connecté.');}
 catch(e){if(btn){btn.disabled=false;btn.textContent='DÉCONNECTER LES AUTRES APPAREILS';}alert('La déconnexion distante a échoué : '+(e.message||'erreur Auth Supabase'));}
}
async function loadFounderSessions(){
 if(!isFounder()||!state.userId||!state.token||state.founderSessionsLoading)return;
 state.founderSessionsLoading=true;state.founderSessionsError='';
 try{const rows=await api('/rest/v1/rpc/busaf_fondateur_sessions',{method:'POST',timeoutMs:20000,body:JSON.stringify({})});state.founderSessions=Array.isArray(rows)?rows:[];state.founderSessionsLoaded=true;}
 catch(e){state.founderSessionsError=e.message||'Impossible de charger les connexions.';}
 finally{state.founderSessionsLoading=false;if(state.screen==='founderSessions')render();}
}
async function founderDisconnectMemberSessions(userId,name){
 if(!isFounder()||!userId||String(userId)===String(state.userId))return;
 if(!confirm('Déconnecter tous les appareils de '+(name||'ce membre')+' ? La personne devra se reconnecter.'))return;
 try{const count=await api('/rest/v1/rpc/busaf_fondateur_deconnecter_membre',{method:'POST',timeoutMs:20000,body:JSON.stringify({p_user_id:userId})});alert('Demande exécutée. '+Number(count||0)+' session(s) révoquée(s). Les jetons déjà émis peuvent rester valides jusqu’à leur expiration.');state.founderSessionsLoaded=false;await loadFounderSessions();}
 catch(e){alert('Déconnexion impossible : '+(e.message||'erreur Supabase'));}
}
function founderSessionsScreen(){
 if(!isFounder())return page('Accès refusé','<div class="notice error">Cette rubrique est réservée au fondateur.</div>');
 if(!state.founderSessionsLoaded&&!state.founderSessionsLoading&&!state.founderSessionsError)loadFounderSessions();
 const rows=state.founderSessions||[];
 const users=new Set(rows.map(x=>String(x.user_id)));
 let body='<section class="profile-section-card"><h3>🛡️ Centre de surveillance des connexions</h3><p>Sessions Auth actuellement valides. La dernière activité correspond au dernier rafraîchissement de session connu par Supabase.</p><div class="profile-detail-row"><span>Sessions actives</span><strong>'+rows.length+'</strong></div><div class="profile-detail-row"><span>Comptes connectés</span><strong>'+users.size+'</strong></div><button class="btn alt" onclick="state.founderSessionsLoaded=false;loadFounderSessions()">↻ ACTUALISER LES CONNEXIONS</button></section>';
 if(state.founderSessionsLoading)body+='<p>Chargement des connexions…</p>';
 else if(state.founderSessionsError)body+='<div class="notice error">'+esc(state.founderSessionsError)+'</div><button class="btn" onclick="state.founderSessionsError=\'\';loadFounderSessions()">RÉESSAYER</button>';
 else if(!rows.length)body+='<div class="notice">Aucune session active retournée par Supabase.</div>';
 else body+=rows.map(s=>'<article class="profile-section-card" style="margin:12px 0"><h3>📱 '+esc(s.nom_complet||'Membre BuSAF')+'</h3><div class="profile-detail-row"><span>Rôle</span><strong>'+esc(s.role||'membre')+'</strong></div><div class="profile-detail-row"><span>E-mail</span><strong>'+esc(s.email||'Non disponible')+'</strong></div><div class="profile-detail-row"><span>Appareil / navigateur</span><strong>'+esc(busafSessionDeviceLabel(s.user_agent))+'</strong></div><div class="profile-detail-row"><span>Connexion depuis</span><strong>'+esc(busafSessionDate(s.created_at))+'</strong></div><div class="profile-detail-row"><span>Dernière activité</span><strong>'+esc(busafSessionDate(s.refreshed_at||s.updated_at))+'</strong></div><div class="profile-detail-row"><span>Adresse IP</span><strong>'+esc(s.ip_address||'Non fournie')+'</strong></div>'+(String(s.user_id)===String(state.userId)?'<div class="notice">Votre session de fondateur est protégée depuis cette rubrique.</div>':'<button class="btn red" data-user-id="'+esc(s.user_id)+'" data-user-name="'+esc(s.nom_complet||'ce membre')+'" onclick="founderDisconnectMemberSessions(this.dataset.userId,this.dataset.userName)">DÉCONNECTER CE COMPTE</button>')+'</article>').join('');
 return page('🛡️ Appareils et connexions',body);
}
function settingsSecurityScreen(){
 const p=state.profile||{};
 if(!state.authSessionsLoaded&&!state.authSessionsLoading&&!state.authSessionsError&&state.userId&&state.token)loadMyAuthSessions();
 const sessions=Array.isArray(state.authSessions)?state.authSessions:[];
 const sessionRows=state.authSessionsLoading?'<p>Chargement des sessions…</p>':(state.authSessionsError?'<div class="notice error">'+esc(state.authSessionsError)+'</div><button class="btn alt" onclick="state.authSessionsLoaded=false;loadMyAuthSessions()">RÉESSAYER</button>':(sessions.length?sessions.map(s=>'<article class="profile-detail-row" style="display:block;padding:12px 0;border-bottom:1px solid var(--line)"><strong>'+esc(busafSessionDeviceLabel(s.user_agent))+(s.is_current?' · APPAREIL ACTUEL':'')+'</strong><div><small>Connexion : '+esc(busafSessionDate(s.created_at))+'</small></div><div><small>Dernière activité : '+esc(busafSessionDate(s.refreshed_at||s.updated_at))+'</small></div><div><small>Adresse IP : '+esc(s.ip_address||'Non fournie')+'</small></div></article>').join(''):'<p>Aucune session active n’a été retournée par Supabase.</p>'));
 const otherCount=sessions.filter(s=>!s.is_current).length;
 const body='<section class="profile-section-card"><h3>👤 Compte connecté</h3><div class="profile-detail-row"><span>Nom</span><strong>'+esc(p.nom_complet||'—')+'</strong></div><div class="profile-detail-row"><span>E-mail</span><strong>'+esc(state.email||'—')+'</strong></div><div class="profile-detail-row"><span>Rôle</span><strong>'+esc(p.role||'—')+'</strong></div><div class="profile-detail-row"><span>Session</span><strong>'+(state.token&&state.userId?'Connectée':'Non connectée')+'</strong></div><button class="btn alt" onclick="setScreen(\'account\')">MODIFIER MES INFORMATIONS</button></section>'
 +'<section class="profile-section-card"><h3>📱 Appareils et sessions</h3><p>Sessions enregistrées par Supabase. Le nom de l’appareil est estimé à partir du navigateur transmis.</p>'+sessionRows+'<button class="btn alt" onclick="state.authSessionsLoaded=false;loadMyAuthSessions()">ACTUALISER LA LISTE</button>'+(otherCount?'<button class="btn red" id="busafDisconnectOthers" onclick="disconnectOtherSessions()">DÉCONNECTER LES AUTRES APPAREILS ('+otherCount+')</button>':'<p class="notice">Aucune autre session à déconnecter.</p>')+'<p><small>La déconnexion distante concerne toutes les autres sessions, pas un appareil choisi individuellement. Un jeton d’accès déjà émis peut rester valable jusqu’à son expiration.</small></p></section>'
 +'<section class="profile-section-card"><h3>🔑 Mot de passe</h3><p>Le mot de passe actuel sera vérifié avant toute modification.</p><button class="btn" onclick="openChangePassword()">MODIFIER MON MOT DE PASSE</button><button class="btn alt" onclick="forgot()">MOT DE PASSE OUBLIÉ</button></section>'
 +'<section class="profile-section-card"><h3>🚪 Session actuelle</h3><p>Fermer cette session BuSAF sur cet appareil.</p><button class="btn red" onclick="confirmLogout()">SE DÉCONNECTER</button></section>'
 +'<button class="btn alt" onclick="setScreen(\''+(isFounder()?'founder':'member')+'\')">← RETOUR À L’ACCUEIL</button>';
 return page('🛡️ Paramètres et sécurité',body);
}
function openChangePassword(){
 if(!state.userId||!state.token){alert('Reconnecte-toi à ton compte BuSAF.');return;}
 openModal('🔑 Modifier le mot de passe','<label>Mot de passe actuel</label><input id="busafCurrentPassword" type="password" autocomplete="current-password"><label>Nouveau mot de passe</label><input id="busafNewPassword" type="password" minlength="8" autocomplete="new-password"><label>Confirmer le nouveau mot de passe</label><input id="busafConfirmPassword" type="password" minlength="8" autocomplete="new-password"><div id="busafPasswordChangeMessage" class="notice">Au moins 8 caractères.</div><button class="btn" id="busafPasswordChangeButton" onclick="submitPasswordChange()">ENREGISTRER</button><button class="btn alt" onclick="closeModal()">ANNULER</button>');
}
async function submitPasswordChange(){
 const current=document.getElementById('busafCurrentPassword')?.value||'',next=document.getElementById('busafNewPassword')?.value||'',confirm=document.getElementById('busafConfirmPassword')?.value||'';
 const msg=document.getElementById('busafPasswordChangeMessage'),btn=document.getElementById('busafPasswordChangeButton');
 const show=(v,bad=true)=>{if(msg){msg.className='notice'+(bad?' error':' success');msg.textContent=v;}};
 if(!current||!next||!confirm){show('Remplis les trois champs.');return;} if(next.length<8){show('Le nouveau mot de passe doit contenir au moins 8 caractères.');return;} if(next!==confirm){show('La confirmation ne correspond pas.');return;} if(next===current){show('Choisis un mot de passe différent de l’ancien.');return;}
 if(btn){btn.disabled=true;btn.textContent='VÉRIFICATION…';}
 try{
  const v=await api('/auth/v1/token?grant_type=password',{method:'POST',timeoutMs:20000,headers:{Authorization:'Bearer '+SUPABASE_KEY},body:JSON.stringify({email:state.email,password:current})});
  if(!v?.access_token||String(v.user?.id||'')!==String(state.userId)||String(v.user?.email||'').toLowerCase()!==String(state.email||'').toLowerCase())throw new Error('Le mot de passe actuel ne correspond pas à ce compte.');
  await api('/auth/v1/user',{method:'PUT',timeoutMs:20000,headers:{Authorization:'Bearer '+v.access_token},body:JSON.stringify({password:next})});
  show('Mot de passe modifié avec succès. La session actuelle reste ouverte.',false);
  ['busafCurrentPassword','busafNewPassword','busafConfirmPassword'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  if(btn){btn.disabled=true;btn.textContent='MOT DE PASSE MODIFIÉ';}
 }catch(e){show('Modification impossible : '+(e.message||'erreur Auth Supabase'));if(btn){btn.disabled=false;btn.textContent='RÉESSAYER';}}
}
function memberPrivacy(){return publicPrivacy();}
function memberContact(){return page('📨 Réclamations & aide',`
 <div class="support-member-page">
  <section class="support-member-hero"><span>🛟</span><div><h3>Centre d’assistance BuSAF</h3><p>Une difficulté avec ton compte, une commande, un paiement ou tes commissions ? Envoie une demande détaillée. Tu pourras ensuite suivre son traitement et lire la réponse du fondateur.</p></div></section>
  <section class="support-member-actions"><div><b>✉️ Nouvelle demande</b><p>Explique clairement le problème rencontré. N’indique jamais ton mot de passe ni tes codes secrets.</p><button class="btn" onclick="openContactModal()">ÉCRIRE AU SUPPORT →</button></div><div><b>📋 Mes demandes</b><p>Retrouve tes demandes envoyées, leur statut et les réponses reçues.</p><button class="btn alt" onclick="setScreen('memberSupportRequests')">SUIVRE MES DEMANDES →</button></div></section>
 </div>`);}
function memberHow(){return publicHow();}

function publicQuick(){
 const item=(screen,icon,label)=>`<button class="${state.screen===screen?'active':''}" onclick="setScreen('${screen}')"><span>${icon}</span><small>${label}</small></button>`;
 return `<nav class="busaf-bottom-nav public-bottom-v2">${item('public','⌂','Accueil')}${item('market','▦','MARKET')}${item('boutiques','🏪','Boutiques')}${item('benefits','✧','Avantages')}${item('signup','＋','Inscription')}${item('login','↗','Connexion')}</nav>`;
}

function memberQuick(){
 const active=state.screen;
 const item=(screen,icon,label)=>`<button class="${active===screen?'active':''}" onclick="setScreen('${screen}')"><span>${icon}</span><small>${label}</small></button>`;
 const unread=unreadNotificationCount();
 return `<nav class="busaf-bottom-nav member-bottom-v2">${item('member','⌂','Accueil')}${item('market','▦','MARKET')}${item('stockMarket','↗','RESELLER')}${item('invites','♧','Invités')}<button class="${active==='account'?'active':''}" onclick="setScreen('account')"><span>◉</span><small>Compte</small>${unread?`<i class="bottom-badge">${unread>99?'99+':unread}</i>`:""}</button></nav>`;
}

function founderQuick(){
 const active=state.screen;
 const item=(screen,icon,label)=>`<button class="${active===screen?'active':''}" onclick="setScreen('${screen}')"><span>${icon}</span><small>${label}</small></button>`;
 const unread=unreadNotificationCount();
 return `<nav class="busaf-bottom-nav founder-bottom-v2">${item('founder','⌂','Pilotage')}${item('founderMarket','▦','Marché')}${item('founderMembers','♧','Membres')}${item('founderPayments','▤','Ventes')}${item('founderSessions','🛡️','Connexions')}<button class="${active==='founderWallet'?'active':''}" onclick="setScreen('founderWallet')"><span>◈</span><small>Fonds</small>${unread?`<i class="bottom-badge">${unread>99?'99+':unread}</i>`:""}</button></nav>`;
}

function unreadNotificationCount(){
 return Array.isArray(state.notifications)?state.notifications.filter(n=>n&&!n.read).length:0;
}
function notificationTopHtml(){
 const n=unreadNotificationCount();
 return `<button class="notif-top" onclick="setScreen('notifications')" aria-label="Notifications">🔔 Notifications${n>0?` <span class="notif-count">${n}</span>`:""}</button>`;
}
function workspaceNotificationButton(extraClass=''){
 const n=unreadNotificationCount();
 return '<button type="button" class="workspace-notif-button '+extraClass+'" onclick="setScreen(&quot;notifications&quot;)" aria-label="Ouvrir les notifications" title="Notifications">🔔'+(n?'<span class="workspace-notif-count">'+(n>99?'99+':n)+'</span>':'')+'</button>';
}
function header(member=false){
 const founder=member&&isFounder();
 const label=member?(founder?"ADMINISTRATION":"ESPACE MEMBRE"):"BUSINESS AFRICAIN";
 return `<header class="busaf-shell-header">
  <button class="busaf-brand" onclick="setScreen('${member?(founder?'founder':'member'):'public'}"><span class="busaf-brand-mark">B</span><span><b>BuSAF</b><small>${label}</small></span></button>
  <div class="busaf-header-right">${member?`${notificationTopHtml()}<button class="busaf-profile-shortcut" onclick="setScreen('account')" aria-label="Mon compte">◉</button>`:`<button class="busaf-login-link" onclick="setScreen('login')">Connexion</button><button class="busaf-signup-link" onclick="setScreen('signup')">Créer un compte</button>`}</div>
 </header>`;
}

function render(){
  const themeByScreen = {
   public:"public",member:"member",founder:"founder",founderMarket:"founderMarket",market:"market",boutiques:"market",myBoutique:"member",
   founderDashboard:"founderDashboard",founderStats:"founderDashboard",founderFinance:"founderFinance",
   founderWallet:"founderWallet",money:"money",founderPayments:"founderPayments",orders:"orders",
   founderMembers:"founderMembers",founderDirectInvites:"founderDirectInvites",invites:"invites",
   account:"account",profits:"profits",commissions:"commissions",partner:"partner",
   memberBenefits:"benefits",bonus100:"benefits",stockMarket:"stockMarket",
   busafAcademy:"academy",trainingCenter:"training",certificates:"certificates",
   notifications:"notifications",favorites:"market",rules:"rules",help:"help",privacy:"privacy",contact:"contact",how:"how",
   founderStocks:"founderStocks",founderSettings:"founderSettings",founderSessions:"founderSessions",founderSupport:"founderSupport",memberSupportRequests:"memberSupportRequests",myContents:"member",myLibrary:"member",founderReferral:"founderReferral",
   founderAnnouncements:"founderAnnouncements",signup:"account",login:"account",benefits:"benefits"
  };
  const activeTheme=(state.screen==="member"&&isFounder())?"founder":(themeByScreen[state.screen]||"public");
  document.documentElement.setAttribute("data-busaf-theme",activeTheme);
  const appRoot=document.getElementById("app");
  if(appRoot){
    appRoot.classList.toggle("founder-mode",!!state.userId&&isFounder());
    appRoot.classList.toggle("member-mode",!!state.userId&&!isFounder());
    appRoot.classList.toggle("workspace-dark",false);
  }
 let content="";
 if(!state.userId){
   const map={
    public:publicHome,
    market:publicMarket,
    boutiques:publicBoutiques,
    benefits:publicBenefits,
    profits:publicProfits,
    commissions:publicProfits,
    rules:publicRules,
    signup:signupPage,
    login:loginPage
   };
   content=(map[state.screen]||publicHome)();
   document.getElementById("app").innerHTML=header(false)+`<main class="wrap">${content}</main>`+publicQuick();
 }else{
   // Nettoyage visuel des anciens produits de démonstration dans tous les espaces locaux.
   state.boutiqueProducts=filterRealProducts(state.boutiqueProducts);
   state.marketStockItems=filterRealProducts(state.marketStockItems);
   // Ne pas sauvegarder tout l'état synchroniquement à chaque affichage : cela peut figer les touches sur Android.
   if(isFounder()){
    const founderMap={
     founder:founderHome,member:founderHome,founderMarket:founderMarket,market:founderMarket,boutiques:publicBoutiques,myContents:myContentsScreen,myLibrary:myLibraryScreen,myBoutique:()=>founderPlaceholder("🏪 Boutiques physiques","Consultez les boutiques physiques des membres depuis l’espace public."),
     founderDashboard:founderDashboard,
     founderStats:founderDashboard,
     founderFinance:founderFinance,
     founderWallet:founderWallet,
     founderPayments:founderPayments,
     founderSupport:founderSupport,busafAcademy:busafAcademy,trainingCenter:trainingCenter,
     // Chaque rubrique reconnue doit avoir un écran explicite dans l'espace fondateur.
     help:founderSupport,contact:founderSupport,memberSupportRequests:founderSupport,
     profits:founderFinance,money:founderWallet,stockMarket:founderStocks,
     memberBenefits:()=>founderPlaceholder('🎁 Avantages','Présentation des avantages BuSAF.'),
     favorites:()=>founderPlaceholder('❤️ Favoris','Les favoris du marché sont réservés à l’espace membre.'),
     certificates:()=>founderPlaceholder('🎓 Attestations','Les attestations des membres sont accessibles depuis leur espace personnel.'),
     how:memberHow,
     orders:founderPayments,
     founderMembers:founderMembers,
     founderDirectInvites:founderDirectInvites,
     invites:memberInvites,
     founderReferral:()=>founderPlaceholder('🤝 Parrainage','Gestion du réseau de parrainage et des commissions.'),
     partner:()=>founderPlaceholder('⭐ Partner','Suivi des statuts Partner.'),
     commissions:()=>founderPlaceholder('💰 Commissions','Suivi des commissions.'),
     founderStocks:founderStocks,
     notifications:memberNotifications,
     founderAnnouncements:()=>founderPlaceholder('📢 Annonces','Gestion des communications BuSAF.'),
     privacy:()=>founderPlaceholder('🛡️ Sécurité','Sécurité et protection de BuSAF.'),
     founderSettings:settingsSecurityScreen,founderSessions:founderSessionsScreen,settings:settingsSecurityScreen,
     rules:memberRules,myBoutique:memberBoutique,account:memberAccount,logout:()=>{confirmLogout();return ''; }
    };
    content=(founderMap[state.screen]||founderHome)();
     if(state.screen==='founderReferral')setTimeout(()=>loadFounderReferral().catch(()=>{}),0);
     if(state.screen==='partner')setTimeout(()=>loadFounderPartner().catch(()=>{}),0);
     if(state.screen==='commissions')setTimeout(()=>loadFounderCommissions().catch(()=>{}),0);
     if(state.screen==='founderAnnouncements')setTimeout(()=>loadFounderAnnouncements().catch(()=>{}),0);
     if(state.screen==='founderWallet')setTimeout(()=>loadFounderWallet().catch(()=>{}),0);
    document.getElementById("app").innerHTML=header(true)+`<main class="wrap">${content}</main>`+founderQuick();
    if(state.screen==='founder' && (!state.founderStats || !state.founderStats.loadedAt || Date.now()-state.founderStats.loadedAt>60000)){ setTimeout(()=>{if(state.screen==='founder')founderLoadStats().then(()=>{if(state.screen==='founder')render();}).catch(e=>console.warn('Indicateurs fondateur indisponibles:',e));},0); }
      if(state.screen==='founderMembers' && !state.founderMembersLoaded && !state.founderMembersLoading){ setTimeout(()=>refreshFounderMembers(),0); }
      if(state.screen==='founderPayments' && !state.founderPaymentsLoaded && !state.founderPaymentsLoading){ setTimeout(()=>refreshFounderPayments(),0); }
      if(state.screen==='founderDirectInvites' && !state.directInvitesLoaded && !state.directInvitesLoading){ setTimeout(()=>loadDirectInvites().then(()=>{if(state.screen==='founderDirectInvites')render();}),0); }
      if(state.screen==='founderSupport' && !state.founderSupportLoaded){ setTimeout(()=>refreshFounderSupport(),0); }
      if(state.screen==='founderStocks' && !state.marketCatalogLoaded){ setTimeout(()=>refreshMarketCatalog(),0); }
   }else{
    const map={
     member:memberHome,bonus100:member100Goal,market:memberMarket,boutiques:publicBoutiques,myBoutique:memberBoutique,myContents:myContentsScreen,myLibrary:myLibraryScreen,invites:memberInvites,orders:memberOrders,account:memberAccount,
     profits:memberProfits,commissions:memberCommissions,partner:memberPartner,memberBenefits:memberAdvantages,money:memberMoney,favorites:memberFavorites,
     stockMarket:memberStockMarket,notifications:memberNotifications,memberSupportRequests:memberSupportRequests,
     busafAcademy:busafAcademy,trainingCenter:trainingCenter,certificates:memberCertificates,
     rules:memberRules,help:memberHelp,privacy:settingsSecurityScreen,settings:settingsSecurityScreen,contact:memberContact,how:memberHow
    };
    content=(map[state.screen]||memberHome)();
    document.getElementById("app").innerHTML=header(true)+`<main class="wrap">${content}</main>`+memberQuick();
     // Charger les indicateurs immédiatement après insertion du tableau de bord dans le DOM.
     // Cette relance directe couvre aussi les sessions déjà mémorisées et les ouvertures par lien.
     if(state.screen==="member"&&!isFounder())setTimeout(()=>{if(state.screen==="member"){loadMemberHomeMetrics();loadMemberWalletBalance();}},0);
     if(state.screen==="member"||state.screen==="partner")setTimeout(()=>loadMemberSalesProgress(),0);
    if(state.screen==="memberSupportRequests"&&!state.memberSupportLoaded)setTimeout(()=>refreshMemberSupport(),0);
    if(state.screen==="certificates"&&!state.busafCertificatesLoaded&&!state.busafCertificatesLoading)setTimeout(()=>loadMemberCertificates(),0);
   }
 }
 const readyApp=document.getElementById("app");
 if(readyApp)readyApp.dataset.busafReady="1";
}

/* Pas de hashchange séparé : le popstate est le seul gestionnaire de navigation.
   Cela évite le double rendu et le retour forcé vers l'Espace membre. */
window.addEventListener("error",e=>console.error("BuSAF:",e.message));
window.addEventListener("unhandledrejection",e=>console.error("BuSAF:",e.reason));

// Chargement commun des données de l'espace après restauration Auth.
 // Le premier rendu ne doit pas être confondu avec un chargement des données :
 // start() affiche l'espace avant Supabase et doit ensuite déclencher ses lectures métier.
 let busafWorkspaceLoadPromise=null;
 async function loadActiveWorkspaceData(){
  if(busafWorkspaceLoadPromise)return busafWorkspaceLoadPromise;
  if(!state.userId||!state.token)return;
  const task=(async()=>{
   if(!state.profile?.id){
    try{await loadProfile();}catch(e){console.warn("Profil BuSAF en attente de synchronisation :",e.message||e);}
   }
   if(!state.profile?.id)return;
   if(isFounder()){
    if(!state.founderStats?.loadedAt||Date.now()-state.founderStats.loadedAt>60000){
     try{await founderLoadStats();if(state.screen==="founder")render();}
     catch(e){console.warn("Indicateurs fondateur en attente :",e.message||e);}
    }
   }else{
    // Au démarrage, le tableau de bord membre était affiché sans charger ses métriques.
    // Ces lectures sont idempotentes/cachées et ne modifient aucune donnée métier.
    // Charger d'abord les données indispensables au tableau de bord.
    // Les favoris et attestations sont chargés à l'ouverture de leurs rubriques :
    // cela évite deux lectures Supabase inutiles à chaque connexion.
    await Promise.allSettled([
     loadMemberHomeMetrics(),
     loadMemberWalletBalance(),
     loadMemberSalesProgress()
    ]);
    if(state.screen==="favorites")await loadFavoriteProducts();
    if(state.screen==="certificates")await loadMemberCertificates();
   }
  })();
  busafWorkspaceLoadPromise=task;
  try{return await task;}
  finally{if(busafWorkspaceLoadPromise===task)busafWorkspaceLoadPromise=null;}
 }

// Actualisation automatique au retour dans l'application ou après une coupure Internet.
// Aucun bouton « Actualiser » ni rechargement complet de la page n'est nécessaire.
let busafLastAutoRefresh=0;
async function refreshVisibleBusafData(){
 const now=Date.now();
 if(now-busafLastAutoRefresh<8000)return;
 busafLastAutoRefresh=now;
 const screen=state.screen;
 if(screen==="market"||screen==="public"||screen==="products"||screen==="founderMarket"||screen==="founderStocks"){
  await loadMarketCatalog(true);
  if(state.screen===screen)render();
 }
 if(state.userId){
  syncSharedBusafEvents().catch(e=>console.warn("Actualisation notifications:",e));
  if(screen==="founderMembers"&&(!state.founderMembersLoaded||now-(state.founderMembersLoadedAt||0)>60000))refreshFounderMembers().then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Actualisation membres:",e));
  if(screen==="founderPayments")refreshFounderPayments().then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Actualisation paiements:",e));
  if(screen==="founderDirectInvites"&&(!state.directInvitesLoaded||now-(state.directInvitesLoadedAt||0)>60000))loadDirectInvites().then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Actualisation invités:",e));
 }
}
// Reprise automatique au retour dans BuSAF : restaure d'abord la session Supabase
// (y compris la rotation du refresh token), puis recharge les données de l'espace actif.
let busafResumePromise=null;
let busafLastResumeAt=0;
// Synchronisation légère de la rubrique actuellement ouverte.
// Les verrous et caches déjà présents empêchent les lectures concurrentes.
let busafActiveRefreshPromise=null;
let busafActiveRefreshAt=0;
async function refreshActiveWorkspaceData(){
 const now=Date.now();
 if(!state.userId||!state.token||document.visibilityState==="hidden")return;
 if(busafActiveRefreshPromise)return busafActiveRefreshPromise;
 if(now-busafActiveRefreshAt<12000)return;
 busafActiveRefreshAt=now;
 const screen=state.screen;
 const task=(async()=>{
  try{
   if(!state.profile?.id){await loadProfile();if(!state.profile?.id)return;}
   if(screen==="member"||screen==="partner"){
    await Promise.allSettled([loadMemberHomeMetrics(),loadMemberWalletBalance(),loadMemberSalesProgress()]);
   }else if(screen==="invites"){
    await loadDirectInvites();
   }else if(screen==="commissions"){
    await loadMemberCommissions();
   }else if(screen==="profits"){
    await loadMemberProfits();
   }else if(screen==="stockMarket"){
    await loadMarketDepot();
    if(state.screen===screen){render();await loadMemberResales();}
   }else if(screen==="founder"){
    if(!state.founderStats?.loadedAt||now-state.founderStats.loadedAt>45000)await founderLoadStats();
   }else if(screen==="founderMembers"){
    await refreshFounderMembers();
   }else if(screen==="founderDirectInvites"){
    await loadDirectInvites();
   }else if(screen==="founderPayments"){
    await refreshFounderPayments();
   }else if(screen==="founderStocks"){
    await loadFounderStocks();
   }
  }catch(e){console.warn("Synchronisation de l'espace actif BuSAF:",e);}
 })();
 busafActiveRefreshPromise=task;
 try{return await task;}finally{if(busafActiveRefreshPromise===task)busafActiveRefreshPromise=null;}
}

async function resumeBusafAfterReturn(){
 const now=Date.now();
 if(busafResumePromise)return busafResumePromise;
 if(now-busafLastResumeAt<5000)return;
 busafLastResumeAt=now;
 busafResumePromise=(async()=>{
  const hasSavedSession=!!(localStorage.getItem("busaf_access_token")||localStorage.getItem("busaf_refresh_token"));
  if(hasSavedSession){
   const wasUserId=state.userId;
   const authenticated=await restoreAuthenticatedSession();
   if(authenticated){
    if(!wasUserId||state.screen==="public"||state.screen==="login"||state.screen==="signup"){
     state.screen="member";
     history.replaceState({busafScreen:state.screen},"",location.pathname+"#"+state.screen);
    }
    render();
    loadActiveWorkspaceData().catch(e=>console.warn("Reprise des données de l'espace BuSAF :",e));
    startBusafDataRealtime().catch(e=>console.warn("Realtime du compte BuSAF :",e));
   }
  }
  await refreshVisibleBusafData();
  const screen=state.screen;
  if(!state.userId)return;
  if(screen==="member"||screen==="partner"){
   loadMemberHomeMetrics();
  }else if(screen==="invites"||screen==="founderDirectInvites"){
   if(screen==="invites")loadDirectInvites().then(()=>{if(state.screen===screen)render();}).catch(e=>console.warn("Reprise invités:",e));
  }else if(screen==="commissions")loadMemberCommissions();
  else if(screen==="profits")loadMemberProfits();
  else if(screen==="stockMarket")loadMarketDepot().then(()=>{if(state.screen===screen){render();loadMemberResales();}}).catch(e=>console.warn("Reprise stock:",e));
 })().catch(e=>console.warn("Reprise automatique BuSAF:",e)).finally(()=>{busafResumePromise=null;});
 return busafResumePromise;
}
window.addEventListener("online",()=>{resumeBusafAfterReturn().catch(e=>console.warn("Reconnexion BuSAF:",e));});
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")resumeBusafAfterReturn().catch(e=>console.warn("Retour BuSAF:",e));});
window.addEventListener("pageshow",(event)=>{if(event.persisted)resumeBusafAfterReturn().catch(e=>console.warn("Réouverture BuSAF:",e));});

async function start(){
  try{
    // Ne pas suspendre le premier affichage pour un lien de récupération ordinaire.
    // L'authentification et les lectures Supabase démarrent après le rendu initial.
    if(location.hash.includes("type=recovery")){
      const recovery=await handlePasswordRecovery();
      if(recovery)return;
    }

    const rawHash=location.hash.replace(/^#/,"");
    const routeParts=rawHash.split("?");
    const route=routeParts[0]||"";
    const routeParams=new URLSearchParams(routeParts.slice(1).join("?"));
    const inviteFromLink=(routeParams.get("invite")||"").trim().toUpperCase();
    const sharedProductId=routeParams.get("product")||"";
    if(inviteFromLink)localStorage.setItem("busaf_pending_invite",inviteFromLink);
    if(sharedProductId)localStorage.setItem("busaf_shared_product",sharedProductId);

    // Première peinture immédiate : ne jamais attendre Supabase pour afficher le site.
    const savedUserId=localStorage.getItem("busaf_user_id")||"";
    const savedAccess=localStorage.getItem("busaf_access_token")||"";
    const savedEmail=localStorage.getItem("busaf_email")||"";
    if(savedUserId){
      state.userId=savedUserId;
      state.token=savedAccess;
      state.email=savedEmail;
      // Conserver la rubrique privée demandée dans le hash lors d'un rechargement
      // (ex. Formation ou Académie) au lieu de renvoyer systématiquement au tableau de bord.
      const authenticatedRoutes=["public","market","boutiques","benefits","profits","commissions","rules","member","myBoutique","invites","orders","account","partner","memberBenefits","money","stockMarket","favorites","notifications","help","privacy","contact","how","founder","founderMarket","founderDashboard","founderStats","founderFinance","founderWallet","founderPayments","founderMembers","founderDirectInvites","founderReferral","founderStocks","founderAnnouncements","founderSettings","founderSupport","memberSupportRequests","myContents","myLibrary","busafAcademy","trainingCenter","certificates"];
      state.screen=authenticatedRoutes.includes(route)?route:"member";
    }else if(route && ["public","market","boutiques","benefits","profits","commissions","rules","signup","login"].includes(route)){
      state.screen=route;
    }else{
      state.screen=sharedProductId?"signup":"public";
    }
    history.replaceState({busafScreen:state.screen},"",location.pathname+"#"+state.screen);
    render();

    // Les requêtes réseau se font après l'affichage et ne bloquent plus l'accueil.
    // Mémoriser l'écran initial : si le membre navigue pendant la restauration Auth,
    // la réponse Supabase ne doit pas écraser sa navigation (ex. Formation).
    const screenAtRestoreStart=state.screen;
    const restoreTask=restoreAuthenticatedSession().then(authenticated=>{
      if(authenticated){
        // La rubrique choisie avant la restauration reste prioritaire.
        // Ne jamais forcer l'accueil membre ici : cela écrasait Formation,
        // Académie et les autres rubriques après quelques secondes.
        if(state.screen===screenAtRestoreStart)state.screen=screenAtRestoreStart;
        render();
        loadActiveWorkspaceData().catch(e=>console.warn("Chargement initial de l'espace BuSAF :",e));
        syncConfirmedMarketPurchases().catch(e=>console.warn("Achats non synchronisés :",e));
        // Realtime vidéo chargé uniquement à l’ouverture d’une réunion, pas à chaque connexion.
        syncSharedBusafEvents().catch(e=>console.warn("Événements non synchronisés :",e));
        startBusafDataRealtime().catch(e=>console.warn("Realtime du compte BuSAF :",e));
        if(!window.busafSyncTimer)window.busafSyncTimer=setInterval(()=>{
          // En arrière-plan, suspendre les appels périodiques : le retour au premier plan
          // déclenche déjà resumeBusafAfterReturn() et la remise à jour nécessaire.
          if(document.visibilityState!=="visible"||!navigator.onLine)return;
          syncSharedBusafEvents();
          refreshActiveWorkspaceData();
          syncConfirmedMarketPurchases();
        },15000);
      }
      return authenticated;
    }).catch(e=>{
      console.warn("Restauration de session BuSAF différée :",e);
      return false;
    });

    // Le catalogue démarre indépendamment de la restauration Auth.
    if(["public","market","signup"].includes(state.screen) || savedUserId){
      loadMarketCatalog().then(()=>{
        if(!state.userId && ["public","market"].includes(state.screen))render();
      }).catch(e=>console.warn("Marché non chargé :",e));
    }
    await restoreTask;
  }catch(e){
    console.error("Erreur démarrage BuSAF:",e);
    try{
      state.userId=state.userId||localStorage.getItem("busaf_user_id")||"";
      state.email=state.email||localStorage.getItem("busaf_email")||"";
      state.token=state.token||localStorage.getItem("busaf_access_token")||"";
      state.screen=state.userId?(state.profile&&isFounder()?"founder":"member"):"public";
      state.sales=Array.isArray(state.sales)?state.sales:[];
      state.orders=Array.isArray(state.orders)?state.orders:[];
      state.invites=Array.isArray(state.invites)?state.invites:[];
      state.boutiqueProducts=Array.isArray(state.boutiqueProducts)?state.boutiqueProducts:[];
      render();
    }catch(renderError){
      console.error("Erreur rendu BuSAF:",renderError);
      const app=document.getElementById("app");
      if(app)app.innerHTML='<main style="padding:24px;font-family:Arial;text-align:center"><h2>🌍 BuSAF</h2><p>Une erreur technique empêche l’affichage.</p><button onclick="location.reload()">RECHARGER</button></main>';
    }
  }
}

// Lancer réellement la restauration de session à chaque ouverture/actualisation.
// Le script est placé en fin de body : le DOM est déjà disponible.
if(!window.__busafStartLaunched){window.__busafStartLaunched=true;start();}

// Visionneuse photo : le bouton Retour Android ferme d'abord le zoom.
let busafPhotoHistoryEntry = false;
window.openPhotoLightbox=function(src,alt){
  const box=document.getElementById("photoLightbox");
  const img=document.getElementById("photoLightboxImage");
  if(!box||!img||!src)return;
  if(!box.classList.contains("open")){
    const currentState=(history.state&&typeof history.state==="object")?history.state:{};
    history.pushState({...currentState,busafPhotoLightbox:true},"",location.href);
    busafPhotoHistoryEntry=true;
  }
  img.src=src;img.alt=alt||"Photo BuSAF";
  box.classList.add("open");box.setAttribute("aria-hidden","false");
  document.body.style.overflow="hidden";
};
window.closePhotoLightbox=function(fromBackButton){
  const box=document.getElementById("photoLightbox");
  const img=document.getElementById("photoLightboxImage");
  const wasOpen=!!(box&&box.classList.contains("open"));
  if(box){box.classList.remove("open");box.setAttribute("aria-hidden","true");}
  if(img)img.src="";
  document.body.style.overflow="";
  if(!fromBackButton&&wasOpen&&busafPhotoHistoryEntry){
    busafPhotoHistoryEntry=false;
    if(history.state&&history.state.busafPhotoLightbox)history.back();
  }
};
document.addEventListener("click",function(e){
  const box=document.getElementById("photoLightbox");
  if(box&&e.target===box)window.closePhotoLightbox(false);
  if(e.target.closest&&e.target.closest(".photo-lightbox-close"))window.closePhotoLightbox(false);
});
document.addEventListener("keydown",function(e){if(e.key==="Escape")window.closePhotoLightbox(false);});
// Le retour photo est traité en priorité par le gestionnaire popstate principal.


/* Visionneuse universelle BuSAF — photos du profil et de toutes les rubriques.
   Zoom tactile (pincement), déplacement, boutons +/- et fermeture par Retour Android. */
(function initBusafUniversalPhotoViewer(){
 if(window.__busafUniversalPhotoViewerReady)return;
 window.__busafUniversalPhotoViewerReady=true;
 let scale=1,panX=0,panY=0,lastTap=0;
 const pointers=new Map();
 let pinchStart=0,pinchScale=1,lastX=0,lastY=0,dragging=false;
 const box=()=>document.getElementById('photoLightbox');
 const photo=()=>document.getElementById('photoLightboxImage');
 function paint(){
  const img=photo();if(!img)return;
  img.style.transform='translate3d('+panX+'px,'+panY+'px,0) scale('+scale+')';
  const reset=document.getElementById('photoZoomReset');
  if(reset)reset.textContent=Math.round(scale*100)+'%';
 }
 function reset(){scale=1;panX=0;panY=0;pointers.clear();dragging=false;paint();}
 const baseOpen=window.openPhotoLightbox;
 window.openPhotoLightbox=function(src,alt){
  if(typeof baseOpen==='function')baseOpen(src,alt);
  reset();
 };
 const baseClose=window.closePhotoLightbox;
 window.closePhotoLightbox=function(fromBackButton){
  if(typeof baseClose==='function')baseClose(fromBackButton);
  reset();
 };
 function zoom(next){
  const old=scale;scale=Math.max(1,Math.min(5,Number(next)||1));
  if(scale===1){panX=0;panY=0;}
  else if(scale!==old){panX*=scale/old;panY*=scale/old;}
  paint();
 }
 document.addEventListener('click',function(e){
  const target=e.target;
  if(!(target instanceof Element))return;
  const img=target.closest('#app img');
  if(!img||img.closest('#photoLightbox,.photo-stage,[data-no-photo-zoom],.no-photo-zoom'))return;
  if(img.closest('button,a, input, label'))return;
  const src=img.currentSrc||img.src;
  if(!src||src.startsWith('data:image/svg'))return;
  e.preventDefault();
  window.openPhotoLightbox(src,img.alt||'Photo BuSAF');
 },true);
 document.addEventListener('click',function(e){
  const target=e.target;
  if(!(target instanceof Element))return;
  if(target.closest('#photoZoomIn')){e.preventDefault();zoom(scale+0.25);}
  else if(target.closest('#photoZoomOut')){e.preventDefault();zoom(scale-0.25);}
  else if(target.closest('#photoZoomReset')){e.preventDefault();reset();}
 });
 const img=photo();
 if(img){
  img.addEventListener('pointerdown',function(e){
   if(!box()?.classList.contains('open'))return;
   img.setPointerCapture?.(e.pointerId);
   pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
   if(pointers.size===2){
    const p=[...pointers.values()];
    pinchStart=Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y)||1;pinchScale=scale;dragging=false;
   }else if(pointers.size===1){lastX=e.clientX;lastY=e.clientY;dragging=true;}
  });
  img.addEventListener('pointermove',function(e){
   if(!pointers.has(e.pointerId))return;
   const old=pointers.get(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
   if(pointers.size===2){
    const p=[...pointers.values()],dist=Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y);
    zoom(pinchScale*(dist/(pinchStart||dist||1)));
   }else if(dragging&&scale>1){
    panX+=e.clientX-lastX;panY+=e.clientY-lastY;lastX=e.clientX;lastY=e.clientY;paint();
   }else{lastX=e.clientX;lastY=e.clientY;}
  });
  const endPointer=e=>{pointers.delete(e.pointerId);if(pointers.size<2)pinchStart=0;if(!pointers.size)dragging=false;};
  img.addEventListener('pointerup',endPointer);img.addEventListener('pointercancel',endPointer);
  img.addEventListener('dblclick',function(e){e.preventDefault();zoom(scale>1?1:2);});
  img.addEventListener('click',function(e){
   const now=Date.now();if(now-lastTap<320){e.preventDefault();zoom(scale>1?1:2);lastTap=0;}else lastTap=now;
  });
 }
 document.addEventListener('keydown',function(e){
  if(!box()?.classList.contains('open'))return;
  if(e.key==='+'||e.key==='='){e.preventDefault();zoom(scale+0.25);}
  if(e.key==='-'||e.key==='_'){e.preventDefault();zoom(scale-0.25);}
 });
})();
