import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { PDFDocument, StandardFonts, rgb } from "https://esm.sh/pdf-lib@1.17.1";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
const BUCKET = "attestations-commerciales-busaf";
const SIGNATORY = "Halidou Lenglengué";
const VALID = ["confirmee","confirmée","confirme","confirmé","validee","validée","valide","terminee","terminée","completed","complete","success","paid","successful"];
const reply = (status:number, body:Record<string,unknown>) => new Response(JSON.stringify(body), {status,headers});
const safe = (v:unknown,max=120) => String(v ?? "").normalize("NFKC").replace(/[<>]/g,"").trim().slice(0,max);
const plain = (s:string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[’‘]/g,"'");

async function makePdf(name:string, code:string, ref:string, date:string, type:"10_mensuelles"|"100_cumulees", count:number, period:string) {
  const pdf=await PDFDocument.create();
  const isCentury=type==="100_cumulees";
  pdf.setTitle(isCentury?"Attestation d'excellence commerciale BuSAF - 100 ventes":"Attestation de performance commerciale BuSAF - 10 ventes mensuelles");
  pdf.setAuthor("BuSAF - Business Africain");
  pdf.setSubject("Ventes de produits numeriques confirmees");
  const page=pdf.addPage([842,595]);
  const regular=await pdf.embedFont(StandardFonts.Helvetica);
  const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  const signatureFont=await pdf.embedFont(StandardFonts.HelveticaOblique);
  const ivory=rgb(0.99,0.98,0.94), brown=rgb(0.28,0.18,0.09), gold=rgb(0.72,0.53,0.22);
  const pale=rgb(0.94,0.88,0.72), teal=rgb(0.10,0.32,0.30), dark=rgb(0.16,0.16,0.15);
  const white=rgb(1,1,1);
  page.drawRectangle({x:0,y:0,width:842,height:595,color:ivory});
  page.drawRectangle({x:14,y:14,width:814,height:567,borderColor:brown,borderWidth:isCentury?5:2.5});
  page.drawRectangle({x:25,y:25,width:792,height:545,borderColor:gold,borderWidth:isCentury?3:1.3});
  page.drawRectangle({x:37,y:37,width:768,height:521,borderColor:pale,borderWidth:1});
  const corners=[[48,48],[794,48],[48,547],[794,547]] as [number,number][];
  for(const [x,y] of corners){
    page.drawCircle({x,y,size:isCentury?13:8,color:gold});
    page.drawCircle({x,y,size:isCentury?8:3,color:brown});
    if(isCentury){page.drawCircle({x,y,size:3,color:white});}
  }
  const center=(t:string,y:number,size:number,font=regular,color=dark)=>{
    const text=plain(t); const w=font.widthOfTextAtSize(text,size);
    page.drawText(text,{x:(842-w)/2,y,size,font,color});
  };
  if(isCentury){
    // Decorative medal and double laurels
    page.drawCircle({x:421,y:520,size:23,color:pale,borderColor:gold,borderWidth:2});
    page.drawCircle({x:421,y:520,size:15,color:ivory,borderColor:brown,borderWidth:1});
    center("B",512,17,bold,brown);
    for(let i=0;i<7;i++){
      page.drawEllipse({x:300+i*8,y:478+i*1.5,xScale:3,yScale:7,color:gold});
      page.drawEllipse({x:542-i*8,y:478+i*1.5,xScale:3,yScale:7,color:gold});
    }
  } else {
    page.drawRectangle({x:320,y:500,width:202,height:34,color:brown,borderColor:gold,borderWidth:1});
    center("BuSAF",510,22,bold,white);
  }
  center("BuSAF  •  BUSINESS AFRICAIN",isCentury?474:475,11,bold,teal);
  page.drawLine({start:{x:160,y:455},end:{x:682,y:455},thickness:isCentury?2:1,color:gold});
  center(isCentury?"ATTESTATION D'EXCELLENCE COMMERCIALE":"ATTESTATION DE PERFORMANCE COMMERCIALE",isCentury?421:416,isCentury?22:19,bold,brown);
  center(isCentury?"DISTINCTION PRESTIGIEUSE  •  100 VENTES CONFIRMEES":"DISTINCTION MENSUELLE  •  10 VENTES CONFIRMEES",isCentury?389:386,12,bold,teal);
  center("La direction de BuSAF decerne cette distinction a",350,13,regular,dark);
  page.drawRectangle({x:135,y:292,width:572,height:42,color:pale,borderColor:gold,borderWidth:isCentury?2:1});
  const display=plain(safe(name)||"Membre BuSAF");
  const size=Math.min(isCentury?25:23,520/Math.max(1,bold.widthOfTextAtSize(display,isCentury?25:23))*(isCentury?25:23));
  const width=bold.widthOfTextAtSize(display,size);
  page.drawText(display,{x:(842-width)/2,y:304,size,font:bold,color:brown});
  center(isCentury?"pour avoir atteint le seuil exceptionnel de 100 ventes numeriques confirmees.":"pour avoir realise au moins 10 ventes numeriques confirmees durant le meme mois.",260,13,regular,dark);
  center(isCentury?"Cette distinction reconnait sa constance et sa contribution au commerce numerique africain.":"Cette distinction salue son engagement et ses resultats commerciaux au sein de BuSAF.",237,12,regular,dark);
  page.drawRectangle({x:185,y:188,width:472,height:34,color:isCentury?brown:teal,borderColor:gold,borderWidth:1});
  center(isCentury?"100 VENTES CUMULEES • SEUIL ATTEINT":"10 VENTES • "+period,200,12,bold,white);
  center("Code membre : "+(safe(code,70)||"Non renseigne"),160,10,bold,brown);
  center("Reference : "+ref,141,9,regular,dark);
  center("Date d'attribution : "+date,124,9,regular,dark);
  page.drawLine({start:{x:280,y:94},end:{x:562,y:94},thickness:1,color:gold});
  center("LE FONDATEUR DE BuSAF",77,9,bold,teal);
  center(SIGNATORY,57,17,signatureFont,brown);
  center("Signature electronique nominative • BuSAF",40,8,regular,dark);
  return await pdf.save();
}

Deno.serve(async(req:Request)=>{
  if(req.method==="OPTIONS") return new Response("ok",{headers});
  if(req.method!=="POST") return reply(405,{error:"Methode non autorisee."});
  try{
    const url=Deno.env.get("SUPABASE_URL"), key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if(!url||!key) return reply(500,{error:"Configuration serveur BuSAF incomplete."});
    const auth=req.headers.get("Authorization")||"";
    const token=auth.toLowerCase().startsWith("bearer ")?auth.slice(7).trim():"";
    if(!token) return reply(401,{error:"Connexion requise."});
    const admin=createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false}});
    const {data:authData,error:authError}=await admin.auth.getUser(token);
    if(authError||!authData.user) return reply(401,{error:"Session invalide. Reconnecte-toi."});
    const userId=authData.user.id;
    const {data:profile,error:profileError}=await admin.from("profils_busaf").select("id,nom_complet,code_parrain").eq("user_id",userId).maybeSingle();
    if(profileError||!profile) return reply(403,{error:"Profil BuSAF introuvable."});
    const body=await req.json().catch(()=>({}));
    const action=safe(body.action,30);
    if(!["get_status","download"].includes(action)) return reply(400,{error:"Action inconnue."});
    const {data:stats,error:statsError}=await admin.rpc("busaf_stats_attestations_commerciales",{p_user_id:userId});
    if(statsError) throw statsError;
    const stat=Array.isArray(stats)?stats[0]:stats;
    const total=Number(stat?.ventes_total||0), monthly=Number(stat?.ventes_mois||0), period=safe(stat?.periode_mois,7);
    const eligible:{type:"10_mensuelles"|"100_cumulees";periode:string;count:number}[]=[];
    const qualifiedMonths=Array.isArray(stat?.mois_qualifies)?stat.mois_qualifies:[];
    for(const month of qualifiedMonths){
      const monthPeriod=safe(month?.periode,7), monthCount=Number(month?.total||0);
      if(/^\d{4}-\d{2}$/.test(monthPeriod)&&monthCount>=10)
        eligible.push({type:"10_mensuelles",periode:monthPeriod,count:monthCount});
    }
    if(total>=100) eligible.push({type:"100_cumulees",periode:"cumul",count:total});
    const issued=[];
    for(const item of eligible){
      const {data:existing,error:readError}=await admin.from("busaf_attestations_commerciales").select("id,type_attestation,periode,ventes_confirmees,reference,storage_path,created_at").eq("user_id",userId).eq("type_attestation",item.type).eq("periode",item.periode).maybeSingle();
      if(readError) throw readError;
      if(existing){issued.push(existing);continue;}
      const ref=(item.type==="100_cumulees"?"BUSAF-100-":"BUSAF-10-")+crypto.randomUUID().slice(0,8).toUpperCase();
      const path=userId+"/"+ref+".pdf";
      const date=new Date().toLocaleDateString("fr-FR",{day:"numeric",month:"long",year:"numeric",timeZone:"Africa/Ouagadougou"});
      const bytes=await makePdf(profile.nom_complet||"Membre BuSAF",profile.code_parrain||"",ref,date,item.type,item.count,item.periode);
      const {error:uploadError}=await admin.storage.from(BUCKET).upload(path,bytes,{contentType:"application/pdf",upsert:false});
      if(uploadError) throw uploadError;
      const {data:created,error:createError}=await admin.from("busaf_attestations_commerciales").insert({
        user_id:userId,profil_id:profile.id,type_attestation:item.type,periode:item.periode,
        ventes_confirmees:item.count,reference:ref,storage_path:path
      }).select("id,type_attestation,periode,ventes_confirmees,reference,storage_path,created_at").single();
      if(createError){
        await admin.storage.from(BUCKET).remove([path]);
        if(createError.code==="23505"){
          const {data:race}=await admin.from("busaf_attestations_commerciales").select("id,type_attestation,periode,ventes_confirmees,reference,storage_path,created_at").eq("user_id",userId).eq("type_attestation",item.type).eq("periode",item.periode).maybeSingle();
          if(race){issued.push(race);continue;}
        }
        throw createError;
      }
      issued.push(created);
    }
    if(action==="download"){
      const id=safe(body.id,80);
      const chosen=issued.find((x:any)=>x.id===id);
      if(!chosen) return reply(404,{error:"Attestation introuvable ou seuil non atteint."});
      const {data:signed,error:signError}=await admin.storage.from(BUCKET).createSignedUrl(chosen.storage_path,300,{download:"Attestation-commerciale-BuSAF.pdf"});
      if(signError||!signed?.signedUrl) throw signError||new Error("Lien de telechargement indisponible.");
      return reply(200,{download_url:signed.signedUrl});
    }
    return reply(200,{ventes_total:total,ventes_mois:monthly,periode_mois:period,attestations:issued.map((x:any)=>({id:x.id,type_attestation:x.type_attestation,periode:x.periode,ventes_confirmees:x.ventes_confirmees,reference:x.reference,created_at:x.created_at}))});
  }catch(e){
    console.error("attestations-commerciales-busaf",e);
    return reply(500,{error:"Impossible de verifier ou generer les attestations pour le moment."});
  }
});
