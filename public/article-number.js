// The EAN leads, the former GP number stays visible beside it. Shared by every
// view and PDF so that an article is named the same way everywhere.
(function(root,factory){'use strict';const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.GrabenplanerArticleNumber=api;
}(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  // Stored source rows carry the former number with 13 digits.
  const gpNumber=value=>{const text=String(value??'').trim();return /^0{7}(?!0{6})\d{6}$/.test(text)?text.slice(7):text;};
  const leading=item=>String(item?.leadingNumber||item?.primaryIdentifier||'').trim()||gpNumber(item?.articleNumber);
  const former=item=>{const number=gpNumber(item?.articleNumber);return number&&number!==leading(item)?number:'';};
  const text=item=>{const old=former(item);return leading(item)+(old?' (alt '+old+')':'');};
  // 'used': used goods. 'flagged': marked "Gelegenheit" by the source system,
  // which also covers demo and B stock.
  const usedGoods=item=>item?.usedGoods==='used'?'Gebraucht':item?.usedGoods==='flagged'?'Gelegenheit':'';
  const marked=(label,item)=>{const mark=usedGoods(item);return String(label??'')+(mark?' ('+mark+')':'');};
  const view=item=>{const old=former(item),mark=usedGoods(item);return '<span class="gp-article-number">'+escape(leading(item))+(old?' <small>alt '+escape(old)+'</small>':'')+'</span>'+(mark?' <span class="gp-used-goods">'+mark+'</span>':'');};
  // A receipt line knows its own mark; the article may carry another one.
  const receiptLine=line=>{const marks=[line?.usedGoods,line?.articleDisplay?.usedGoods];
    return {articleNumber:line?.article,leadingNumber:line?.articleDisplay?.leadingNumber,usedGoods:marks.includes('used')?'used':marks.find(Boolean)};};
  // A label has little room: the EAN leads unless it is printed separately.
  const label=(item,eanShown)=>'Art. '+(eanShown?gpNumber(item?.articleNumber):leading({...item,primaryIdentifier:item?.primaryIdentifier||item?.ean}));
  return {label,gpNumber,leading,former,text,view,usedGoods,marked,receiptLine};
}));
