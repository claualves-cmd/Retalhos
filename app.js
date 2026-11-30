(() => {
  const $ = id => document.getElementById(id);
 let map, db, memories=[], pending=[], selectedLatLng=null, selectedPlaceId=null;
let choosingOnMap=false, assigningOnMap=false, previewUrl=null, galleryUrls=[], markerUrls=[], searchTimer=null;
let captureSource="gallery", cameraPosition=null, cameraPlace="", cameraPlaceId=null;
let viewerItems=[], viewerIndex=0, viewerUrl=null, currentPlaceKey=null;

let cameraStream=null;
let cameraOverlay=null;
let cameraBusy=false;
let cameraSessionCount=0;
let cameraGpsPromise=null;
  const DB_NAME='retalhos-memorias-v1', STORE='memories';
  let explorePeriod='all', municipalityCatalogPromise=null, municipalityCatalog=[], geoEnrichmentPromise=null, geoProgress='';

  let mapsTheme = 'antigo';
  let mapsScope = 'world';
  let mapsSelectedPlace = '';
  let mapsInstance = null;
  let mapsMarkersLayer = null;
  let mapsPhotoUrls = [];

  const SHOP_PRODUCTS = [
    {
      id: 'poster-manta',
      category: 'posters',
      tag: 'DESTAQUE',
      name: 'Póster Manta de Retalhos',
      description: 'Mapa artístico com os teus locais guardados e datas principais.',
      basePrice: 24,
      formats: ['A4 (21 × 30 cm) · +0 €', 'A3 (30 × 42 cm) · +8 €', '50 × 70 cm · +16 €'],
      formatPrices: [0, 8, 16]
    },
    {
      id: 'album-viagem',
      category: 'albuns',
      tag: 'EDIÇÃO FÍSICA',
      name: 'Caderno de Retalhos',
      description: 'Capa em linho com espaço para legendas, carimbos e viagens.',
      basePrice: 19,
      formats: ['Capa creme · +0 €', 'Capa sálvia · +0 €', 'Capa terracota · +2 €'],
      formatPrices: [0, 0, 2]
    },
    {
      id: 'postais-lugar',
      category: 'albuns',
      tag: 'CONJUNTO 6 UN.',
      name: 'Postais de Lugar',
      description: 'Impressão mate em papel texturado para enviar ou guardar.',
      basePrice: 12,
      formats: ['6 postais · +0 €', '12 postais · +7 €'],
      formatPrices: [0, 7]
    },
    {
      id: 'mapa-digital',
      category: 'digital',
      tag: 'DOWNLOAD',
      name: 'Resumo Anual em PDF',
      description: 'Compilação limpa das tuas memórias e territórios visitados.',
      basePrice: 6,
      formats: ['Edição padrão · +0 €', 'Edição alta resolução · +4 €'],
      formatPrices: [0, 4]
    }
  ];
  let shopCategory = 'all';
  let shopSelectedId = SHOP_PRODUCTS[0].id;
  let shopFormatIndex = 0;
  let shopCart = [];

  function toast(message) {
    const element=$('toast'); element.textContent=message; element.style.display='block';
    clearTimeout(toast.timer); toast.timer=setTimeout(()=>element.style.display='none',3000);
  }

  function openDB() {
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open(DB_NAME,1);
      request.onupgradeneeded=()=>{
        if(!request.result.objectStoreNames.contains(STORE))
          request.result.createObjectStore(STORE,{keyPath:'id',autoIncrement:true});
      };
      request.onsuccess=()=>{db=request.result;resolve()};
      request.onerror=()=>reject(request.error);
    });
  }

  function allMemories() {
    return new Promise((resolve,reject)=>{
      const request=db.transaction(STORE).objectStore(STORE).getAll();
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
  }

  function putMemory(item) {
    return new Promise((resolve,reject)=>{
      const request=db.transaction(STORE,'readwrite').objectStore(STORE).add(item);
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
  }

  function updateMemory(item) {
    return new Promise((resolve,reject)=>{
      const request=db.transaction(STORE,'readwrite').objectStore(STORE).put(item);
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
  }

  function deleteMemory(id) {
    return new Promise((resolve,reject)=>{
      const request=db.transaction(STORE,'readwrite').objectStore(STORE).delete(id);
      request.onsuccess=resolve;
      request.onerror=()=>reject(request.error);
    });
  }

  function escapeHtml(value) {
    return String(value||'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  }

  function normalizePlace(value) {
    return String(value || 'Lugar por identificar').trim().toLocaleLowerCase('pt-PT')
      .normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  async function searchPlaces(query, signal) {
    const q=String(query||'').trim();
    if(q.length<2) return [];

    const photonUrl='https://photon.komoot.io/api/?lang=pt&limit=15&q='+encodeURIComponent(q);
    const nominatimUrl='https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&namedetails=1&extratags=1&limit=15&accept-language=pt-PT&q='+encodeURIComponent(q);

    const requests=await Promise.allSettled([
      fetch(photonUrl,{signal}).then(response=>{
        if(!response.ok) throw new Error('Erro Photon');
        return response.json();
      }),
      fetch(nominatimUrl,{signal}).then(response=>{
        if(!response.ok) throw new Error('Erro Nominatim');
        return response.json();
      })
    ]);

    const results=[];

    if(requests[0].status==='fulfilled') {
      const features=requests[0].value.features||[];
      features.forEach(feature=>{
        const p=feature.properties||{};
        const coords=feature.geometry?.coordinates||[];
        if(coords.length<2) return;
        const name=p.name||p.locality||p.city||p.county;
        if(!name) return;
        const context=[
          p.locality && p.locality!==name ? p.locality : '',
          p.city && p.city!==name ? p.city : '',
          p.county && p.county!==name ? p.county : '',
          p.state,p.country
        ].filter(Boolean).filter((value,index,array)=>array.indexOf(value)===index).join(', ');
        results.push({
          name,context,lat:Number(coords[1]),lng:Number(coords[0]),
          placeId:p.osm_type&&p.osm_id ? p.osm_type+'-'+p.osm_id : '',
          category:p.osm_key||p.type||''
        });
      });
    }

    if(requests[1].status==='fulfilled') {
      requests[1].value.forEach(item=>{
        const a=item.address||{};
        const name=item.name||item.namedetails?.name||item.display_name?.split(',')[0];
        if(!name||item.lat===undefined||item.lon===undefined) return;
        const lat=Number(item.lat),lng=Number(item.lon);
        if(!Number.isFinite(lat)||!Number.isFinite(lng)) return;
        const context=[
          a.village||a.hamlet||a.suburb||a.neighbourhood,
          a.town||a.city||a.municipality,a.county,a.state,a.country
        ].filter(Boolean)
         .filter((value,index,array)=>array.indexOf(value)===index)
         .filter(value=>normalizePlace(value)!==normalizePlace(name))
         .join(', ');
        results.push({
          name,context,lat,lng,
          placeId:item.osm_type&&item.osm_id ? item.osm_type+'-'+item.osm_id : '',
          category:item.type||item.category||''
        });
      });
    }

    const unique=[],seen=new Set();
    results.forEach(place=>{
      const key=place.placeId||normalizePlace(place.name)+'-'+place.lat.toFixed(4)+'-'+place.lng.toFixed(4);
      if(seen.has(key)) return;
      seen.add(key);unique.push(place);
    });
    const priority=/monument|attraction|tourism|museum|beach|lake|viewpoint|castle|church|waterfall|park|historic|natural|leisure/i;
    unique.sort((a,b)=>Number(priority.test(b.category))-Number(priority.test(a.category)));
    return unique.slice(0,20);
  }

  function groupKey(memory) {
    return memory.placeId ? 'osm:'+memory.placeId : 'name:'+normalizePlace(memory.place);
  }

  function captureTime(memory) {
    return Number(memory.captureDate||memory.createdAt||0);
  }

  function sortedNewest(items) {
    return [...items].sort((a,b)=>captureTime(b)-captureTime(a)||Number(b.createdAt||0)-Number(a.createdAt||0));
  }

  function memoryPosition(memory) {
    const lat=Number(memory.lat??memory.latitude??memory.coordinates?.lat??memory.location?.lat);
    const lng=Number(memory.lng??memory.longitude??memory.coordinates?.lng??memory.coordinates?.lon??memory.location?.lng??memory.location?.lon);
    if(!Number.isFinite(lat)||!Number.isFinite(lng)||lat < -90||lat > 90||lng < -180||lng > 180) return null;
    return {lat,lng};
  }

  function groupedPlaces() {
    const groups=new Map();
    memories.forEach(memory=>{
      if(!memoryPosition(memory)) return;
      const key=groupKey(memory);
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(memory);
    });
    return [...groups.entries()].map(([key,items])=>{
      const sorted=sortedNewest(items);
      return {key,items:sorted,latest:sorted[0],place:sorted[0].place||'Lugar por identificar'};
    });
  }

  function photoBlobOf(memory) {
    return memory.blob||memory.photoBlob||memory.imageBlob||memory.photo||memory.image||null;
  }
// =====================================
// DETEÇÃO DE FOTOGRAFIAS REPETIDAS
// =====================================

async function photoFingerprint(blob) {
  if(!blob || !(blob instanceof Blob)) return null;

  if(!globalThis.crypto?.subtle) return null;

  const buffer=await blob.arrayBuffer();
  const hash=await crypto.subtle.digest('SHA-256',buffer);

  return [...new Uint8Array(hash)]
    .map(byte=>byte.toString(16).padStart(2,'0'))
    .join('');
}

async function checkDuplicatePhoto(blob) {
  const fingerprint=await photoFingerprint(blob);

  if(!fingerprint) {
    return {duplicate:false,fingerprint:null};
  }

  for(let i=0;i<memories.length;i++) {
    const memory=memories[i];

    let existingFingerprint=memory.fingerprint||null;

    // Fotografias antigas: calcula a assinatura apenas uma vez.
    if(!existingFingerprint) {
      const oldBlob=photoBlobOf(memory);

      if(oldBlob instanceof Blob) {
        try {
          existingFingerprint=await photoFingerprint(oldBlob);

          if(existingFingerprint) {
            const updated={...memory,fingerprint:existingFingerprint};
            await updateMemory(updated);
            memories[i]=updated;
          }
        } catch(error) {
          continue;
        }
      }
    }

    if(existingFingerprint===fingerprint) {
      return {
        duplicate:true,
        fingerprint
      };
    }
  }

  return {
    duplicate:false,
    fingerprint
  };
}
  function formatDate(timestamp) {
    if(!timestamp) return 'Data desconhecida';
    return new Date(timestamp).toLocaleDateString('pt-PT',{day:'2-digit',month:'2-digit',year:'numeric'});
  }

  function dateYear(timestamp) {
    if(!timestamp) return 'Sem data';
    return String(new Date(timestamp).getFullYear());
  }

  function photoIcon(memory) {
    const blob=photoBlobOf(memory);
    if(!(blob instanceof Blob)) return L.divIcon({className:'retalhos-photo-icon',iconSize:[24,32],iconAnchor:[12,16],html:'<div class="photo-marker"></div>'});
    const url=URL.createObjectURL(blob); markerUrls.push(url);
    return L.divIcon({className:'retalhos-photo-icon',iconSize:[24,32],iconAnchor:[12,16],html:'<div class="photo-marker"><img src="'+url+'" alt=""></div>'});
  }

  function drawMemories() {
    if(!map) return;
    map.eachLayer(layer=>{if(layer instanceof L.Marker) map.removeLayer(layer)});
    markerUrls.forEach(url=>URL.revokeObjectURL(url)); markerUrls=[];
    const places=groupedPlaces();
    places.forEach(group=>{
      const position=memoryPosition(group.latest);
      if(!position) return;
      const marker=L.marker([position.lat,position.lng],{icon:photoIcon(group.latest),title:group.place,riseOnHover:true}).addTo(map);
      marker.on('click',()=>showPlaceGallery(group.key));
    });
    $('counter').textContent=memories.length?' · '+memories.length+(memories.length===1?' memória':' memórias'):' · Ainda sem memórias';
    $('empty-state').style.display=places.length?'none':'block';
  }

  function initMap() {
    map = L.map('map', {
      zoomControl: false,
      preferCanvas: true
    }).setView([39.55, -8.0], 6);

    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 19,
        attribution: 'Tiles © Esri'
      }
    ).addTo(map);

    map.on('click', event => {
      if (assigningOnMap) {
        selectedLatLng = event.latlng;
        selectedPlaceId = null;
        assigningOnMap = false;
        $('assignPlace').value = 'Local escolhido no mapa';
        $('assignPlace').dataset.mapName = '1';
        toast('Local selecionado. Agora associa as fotografias.');
        return;
      }

      if (!choosingOnMap) return;

      selectedLatLng = event.latlng;
      selectedPlaceId = null;
      choosingOnMap = false;
      $('modal').classList.add('open');
      $('locationNote').textContent =
        'Localização escolhida manualmente no mapa. Escreve também o nome do local.';
      toast('Localização selecionada.');
    });

    map.whenReady(() => {
      setTimeout(() => map.invalidateSize({ pan: false }), 150);
    });

    window.addEventListener('resize', () => {
      map.invalidateSize({ pan: false });
    });
  }

  function openViewer(items,index) {
    viewerItems=items; viewerIndex=index; renderViewer();
    $('viewer').classList.add('open');
  }

  function renderViewer() {
    const memory=viewerItems[viewerIndex];
    if(!memory) return;
    if(viewerUrl) URL.revokeObjectURL(viewerUrl);
    const blob=photoBlobOf(memory);
    if(blob instanceof Blob) {
      viewerUrl=URL.createObjectURL(blob);
      $('viewerImage').src=viewerUrl;
    } else $('viewerImage').removeAttribute('src');
    $('viewerDate').textContent=formatDate(captureTime(memory));
    $('viewerPrev').style.visibility=viewerItems.length>1?'visible':'hidden';
    $('viewerNext').style.visibility=viewerItems.length>1?'visible':'hidden';
  }

  function closeViewer() {
    $('viewer').classList.remove('open');
    if(viewerUrl) URL.revokeObjectURL(viewerUrl);
    viewerUrl=null; $('viewerImage').removeAttribute('src');
  }

  $('viewerClose').onclick=closeViewer;
  $('viewerPrev').onclick=()=>{
    if(!viewerItems.length) return;
    viewerIndex=(viewerIndex-1+viewerItems.length)%viewerItems.length; renderViewer();
  };
  $('viewerNext').onclick=()=>{
    if(!viewerItems.length) return;
    viewerIndex=(viewerIndex+1)%viewerItems.length; renderViewer();
  };
  document.addEventListener('keydown',event=>{
    if(!$('viewer').classList.contains('open')) return;
    if(event.key==='Escape') closeViewer();
    if(event.key==='ArrowLeft') $('viewerPrev').click();
    if(event.key==='ArrowRight') $('viewerNext').click();
  });

  function showPlaceGallery(key) {
    const group=groupedPlaces().find(item=>item.key===key);
    if(!group) return;
    currentPlaceKey=key;
    $('map-wrap').style.display='none';
    $('panel').classList.add('open');
    $('panelTitle').textContent=group.place;
    renderPlaceGallery(key);
  }

  function renderPlaceGallery(key) {
    const group=groupedPlaces().find(item=>item.key===key);
    const items=group?sortedNewest(group.items):[];
    galleryUrls.forEach(url=>URL.revokeObjectURL(url)); galleryUrls=[];
    const years=new Map();
    items.forEach(memory=>{
      const year=dateYear(captureTime(memory));
      if(!years.has(year)) years.set(year,[]);
      years.get(year).push(memory);
    });

    $('panelContent').innerHTML=items.length
      ? '<div class="place-count">'+items.length+(items.length===1?' memória deste local':' memórias deste local')+'</div>'+
        [...years.entries()].map(([year,yearItems])=>
          '<section><h3 class="year-heading">'+escapeHtml(year)+'</h3><div class="photo-grid">'+
          yearItems.map(memory=>{
            const index=items.findIndex(item=>item.id===memory.id);
            return '<article class="memory-card memory-photo" data-view-index="'+index+'">'+
              '<img data-photo="'+memory.id+'" alt=""><span class="photo-date">'+formatDate(captureTime(memory))+'</span>'+
              '<div class="memory-info"><strong>'+escapeHtml(memory.place||group.place)+'</strong>'+
              '<button class="delete-button" data-delete="'+memory.id+'">Apagar memória</button></div></article>';
          }).join('')+'</div></section>'
        ).join('')
      : '<div class="empty-gallery">Ainda não há fotografias neste local.</div>';

    items.forEach(memory=>{
      const image=$('panelContent').querySelector('[data-photo="'+memory.id+'"]');
      const blob=photoBlobOf(memory);
      if(image&&blob instanceof Blob) {const url=URL.createObjectURL(blob);galleryUrls.push(url);image.src=url}
    });

    $('panelContent').querySelectorAll('[data-view-index]').forEach(card=>{
      card.onclick=event=>{
        if(event.target.closest('[data-delete]')) return;
        openViewer(items,Number(card.dataset.viewIndex));
      };
    });
    $('panelContent').querySelectorAll('[data-delete]').forEach(button=>{
      button.onclick=async event=>{
        event.stopPropagation();
        if(!confirm('Apagar esta memória deste dispositivo?')) return;
        await deleteMemory(Number(button.dataset.delete));
        memories=await allMemories(); drawMemories(); renderPlaceGallery(key);
      };
    });
  }

  function unlocatedMemories() {
    return sortedNewest(memories.filter(memory=>!memoryPosition(memory)));
  }

  function renderUnlocatedFolder() {
    const items=unlocatedMemories();
    galleryUrls.forEach(url=>URL.revokeObjectURL(url)); galleryUrls=[];
    $('panelTitle').textContent='Sem localização ou a localizar';

    $('panelContent').innerHTML=items.length
      ? '<div class="unlocated-tools"><strong>Organizar fotografias</strong>'+
        '<p class="location-note">Seleciona as fotografias que pertencem ao mesmo local. Depois pesquisa o local ou escolhe-o no mapa.</p>'+
        '<label class="field" for="assignPlace">Local das fotografias selecionadas</label>'+
        '<input id="assignPlace" type="text" placeholder="Ex.: Lamego, Praia das Maçãs…">'+
        '<div id="assignSuggestions" class="suggestions"></div>'+
        '<button class="secondary" id="selectAllUnlocated">Selecionar todas</button>'+
        '<button class="secondary" id="assignMap">Escolher local no mapa</button>'+
        '<button class="primary" id="assignSelected">Associar fotografias selecionadas</button></div>'+
        '<div class="photo-grid">'+items.map(memory=>
          '<article class="memory-card memory-photo" data-unlocated-card="'+memory.id+'">'+
          '<input class="select-memory" type="checkbox" data-unlocated-check value="'+memory.id+'">'+
          '<img data-unlocated-photo="'+memory.id+'" alt=""><span class="photo-date">'+formatDate(captureTime(memory))+'</span>'+
          '<div class="memory-info"><strong>'+escapeHtml(memory.name||'Fotografia')+'</strong></div></article>'
        ).join('')+'</div>'
      : '<div class="empty-gallery">Não há fotografias por localizar. As fotografias sem GPS aparecerão aqui.</div>';

    items.forEach(memory=>{
      const image=$('panelContent').querySelector('[data-unlocated-photo="'+memory.id+'"]');
      const blob=photoBlobOf(memory);
      if(image&&blob instanceof Blob) {const url=URL.createObjectURL(blob);galleryUrls.push(url);image.src=url}
    });

    $('panelContent').querySelectorAll('[data-unlocated-card]').forEach((card,index)=>{
      card.onclick=event=>{
        if(event.target.matches('input')) return;
        openViewer(items,index);
      };
    });
    if(!items.length) return;

    $('selectAllUnlocated').onclick=()=>{
      const checks=[...$('panelContent').querySelectorAll('[data-unlocated-check]')];
      const allSelected=checks.length>0&&checks.every(input=>input.checked);
      checks.forEach(input=>{input.checked=!allSelected});
      $('selectAllUnlocated').textContent=allSelected?'Selecionar todas':'Desmarcar todas';
    };

    const field=$('assignPlace');
    let timer=null;
    let assignSearchController=null;

    field.addEventListener('input',()=>{
      delete field.dataset.mapName;
      selectedLatLng=null;
      selectedPlaceId=null;
      clearTimeout(timer);

      if(assignSearchController) {
        assignSearchController.abort();
        assignSearchController=null;
      }

      const query=field.value.trim();
      const box=$('assignSuggestions');

      if(query.length<3) {
        box.style.display='none';
        box.innerHTML='';
        return;
      }

      timer=setTimeout(async()=>{
        const searchedText=query;
        const controller=new AbortController();
        assignSearchController=controller;

        box.innerHTML='<button type="button" disabled>A procurar locais…</button>';
        box.style.display='block';

        try {
          const results=await searchPlaces(searchedText,controller.signal);
          if(field.value.trim()!==searchedText) return;
          box.innerHTML='';

          if(!results.length) {
            box.innerHTML='<button type="button" disabled>Não encontrámos esse local. Experimenta outra pesquisa.</button>';
            box.style.display='block';
            return;
          }

          results.forEach(result=>{
            const button=document.createElement('button');
            button.type='button';
            button.textContent=result.context ? result.name+' · '+result.context : result.name;
            button.onclick=()=>{
              field.value=result.name;
              selectedLatLng={lat:result.lat,lng:result.lng};
              selectedPlaceId=result.placeId||null;
              field.dataset.mapName='0';
              box.style.display='none';
            };
            box.appendChild(button);
          });
          box.style.display='block';
        } catch(error) {
          if(error.name==='AbortError') return;
          box.style.display='none';
          toast('Não foi possível pesquisar o local.');
        }
      },650);
    });

    $('assignMap').onclick=()=>{
      $('panel').classList.remove('open'); $('map-wrap').style.display='block';
      assigningOnMap=true; toast('Toca no mapa para escolher o local.');
    };

    $('assignSelected').onclick=async()=>{
      const selected=[...$('panelContent').querySelectorAll('[data-unlocated-check]:checked')].map(input=>Number(input.value));
      if(!selected.length) {toast('Seleciona primeiro as fotografias.');return}
      if(!selectedLatLng) {toast('Escolhe primeiro um local nas sugestões ou no mapa.');return}
      const place=field.value.trim();
      if(!place) {toast('Indica o nome do local.');return}
      for(const id of selected) {
        const memory=memories.find(item=>Number(item.id)===id);
        if(!memory) continue;
        await updateMemory({...memory,place,placeId:selectedPlaceId||null,lat:selectedLatLng.lat,lng:selectedLatLng.lng});
      }
      memories=await allMemories();
      geoEnrichmentPromise=null;
      geoProgress='';
      drawMemories();
      toast(selected.length+' fotografias associadas a '+place+'.');
      showPanel('memories');
    };
  }

  function localToday() {
    const now=new Date();
    return now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')+'-'+String(now.getDate()).padStart(2,'0');
  }

  function openModal(source='gallery') {
    pending=[]; selectedLatLng=null; selectedPlaceId=null; choosingOnMap=false;
    captureSource=source; cameraPosition=null; cameraPlace=''; cameraPlaceId=null;
    $('fileInput').value=''; $('place').value=''; $('captureDate').value=localToday();
    $('placeSuggestions').style.display='none'; $('preview').style.display='none';
    if(previewUrl) {URL.revokeObjectURL(previewUrl);previewUrl=null}
    $('locationNote').textContent='Podes guardar sem localização e organizá-la mais tarde na pasta “Sem localização ou a localizar”.';
    $('modal').classList.add('open');
  }

  function closeModal() {
    $('modal').classList.remove('open'); choosingOnMap=false;
  }

  function openAddChoice() { $('addChoice').classList.add('open'); }
  $('addBtn').onclick=openAddChoice;
  $('firstAdd').onclick=openAddChoice;
  $('closeAddChoice').onclick=()=>$('addChoice').classList.remove('open');
  $('addFromGallery').onclick=()=>{ $('addChoice').classList.remove('open'); openModal('gallery'); $('fileInput').click(); };
  $('addFromCamera').onclick=()=>{
    $('addChoice').classList.remove('open');
    startContinuousCamera();
  };
  $('choosePhoto').onclick=()=>$('fileInput').click();
  $('cancel').onclick=closeModal;

  $('chooseMap').onclick=()=>{
    if(!pending.length) {toast('Escolhe primeiro uma fotografia.');return}
    $('modal').classList.remove('open'); choosingOnMap=true;
    toast('Toca no mapa no local pretendido.');
  };

  let activeSearchController=null;

  $('place').addEventListener('input',()=>{
    const query=$('place').value.trim();
    selectedLatLng=null;
    selectedPlaceId=null;
        clearTimeout(searchTimer);

    if(activeSearchController) {
      activeSearchController.abort();
      activeSearchController=null;
    }

    const box=$('placeSuggestions');
    if(query.length<3) {
      box.style.display='none';
      box.innerHTML='';
      return;
    }

    searchTimer=setTimeout(async()=>{
      const searchedText=query;
      const controller=new AbortController();
      activeSearchController=controller;
      box.innerHTML='<button type="button" disabled>A procurar locais…</button>';
      box.style.display='block';

      try {
        const results=await searchPlaces(searchedText,controller.signal);
        if($('place').value.trim()!==searchedText) return;
        box.innerHTML='';

        if(!results.length) {
          box.innerHTML='<button type="button" disabled>Não encontrámos esse local. Experimenta outra pesquisa ou escolhe no mapa.</button>';
          box.style.display='block';
          return;
        }

        results.forEach(result=>{
          const button=document.createElement('button');
          button.type='button';
          button.textContent=result.context ? result.name+' · '+result.context : result.name;
          button.onclick=()=>{
            $('place').value=result.name;
            selectedLatLng={lat:result.lat,lng:result.lng};
            selectedPlaceId=result.placeId||null;
            box.style.display='none';
            $('locationNote').textContent='Local selecionado: '+button.textContent;
            map.setView([selectedLatLng.lat,selectedLatLng.lng],14);
          };
          box.appendChild(button);
        });
        box.style.display='block';
      } catch(error) {
        if(error.name==='AbortError') return;
        box.innerHTML='<button type="button" disabled>Pesquisa temporariamente indisponível. Tenta novamente ou escolhe no mapa.</button>';
        box.style.display='block';
      }
    },850);
  });

  function exifDateToTimestamp(value) {
    if(!value) return null;
    const date=value instanceof Date?value:new Date(value);
    return isNaN(date.getTime())?null:date.getTime();
  }

  async function getPhotoMetadata(file) {
    try {return await exifr.parse(file,['DateTimeOriginal','CreateDate','GPSLatitude','GPSLongitude'])||{}}
    catch(error) {return {}}
  }

  async function handleSelectedFiles(files,source='gallery') {
    captureSource=source;
    pending=files.filter(file=>file.type.startsWith('image/'));
    if(!pending.length) return;
    if(previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl=URL.createObjectURL(pending[0]);
    $('preview').src=previewUrl;
    $('preview').style.display='block';

    const metadata=await getPhotoMetadata(pending[0]);
    const originalDate=exifDateToTimestamp(metadata.DateTimeOriginal||metadata.CreateDate);
    if(originalDate) {
      const date=new Date(originalDate);
      $('captureDate').value=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,10);
    }

    let gpsFound=false;
    try {
      const gps=await exifr.gps(pending[0]);
      if(gps&&Number.isFinite(gps.latitude)&&Number.isFinite(gps.longitude)) gpsFound=true;
    } catch(error) {}

    if(source==='camera') {
      $('modal').classList.add('open');
      $('locationNote').textContent='A obter a localização do momento…';
      cameraPosition=await getCurrentPosition();
      if(cameraPosition) {
        const found=await reverseGeocode(cameraPosition);
        cameraPlace=found.name; cameraPlaceId=found.placeId;
        selectedLatLng=cameraPosition; selectedPlaceId=cameraPlaceId;
        $('place').value=cameraPlace;
        $('locationNote').textContent='Localização obtida: '+cameraPlace+'. A fotografia será colocada nesse retalho.';
      } else if(gpsFound) {
        $('locationNote').textContent='Usámos as coordenadas GPS guardadas na fotografia.';
      } else {
        $('locationNote').textContent='Não foi possível obter a localização. A fotografia ficará em “Sem localização ou a localizar”.';
      }
    } else {
      $('modal').classList.add('open');
      if(pending.length>1) $('locationNote').textContent='Cada fotografia com GPS será localizada individualmente. As restantes ficam por localizar, a menos que escolhas um local.';
      else if(gpsFound) $('locationNote').textContent='Encontrámos coordenadas GPS nesta fotografia.';
      else $('locationNote').textContent='Esta fotografia não tem GPS. Se escolheres um local, será associada a esse local; caso contrário ficará na pasta “Sem localização ou a localizar”.';
    }
    toast(pending.length+' fotografia'+(pending.length===1?' selecionada.':'s selecionadas.'));
  }

  $('fileInput').addEventListener('change',event=>handleSelectedFiles([...event.target.files],'gallery'));

  function getCurrentPosition() {
    return new Promise(resolve=>{
      if(!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        p=>resolve({lat:p.coords.latitude,lng:p.coords.longitude}),
        ()=>resolve(null),
        {enableHighAccuracy:true,timeout:12000,maximumAge:0}
      );
    });
  }

  async function reverseGeocode(position) {
    try {
      const url='https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=14&lat='+position.lat+'&lon='+position.lng+'&accept-language=pt-PT';
      const response=await fetch(url);
      if(!response.ok) throw new Error('reverse geocode');
      const data=await response.json(),a=data.address||{};
      const name=a.village||a.town||a.city||a.hamlet||a.suburb||a.neighbourhood||a.municipality||data.name||'Localização atual';
      return {name,placeId:data.osm_id?String(data.osm_type||'place')+'-'+data.osm_id:null};
    } catch(error) { return {name:'Localização atual',placeId:null}; }
  }
// =====================================
// CÂMARA CONTÍNUA RETALHOS
// =====================================

function createCameraInterface() {
  if(cameraOverlay) return;

  const style=document.createElement('style');

  style.id='retalhos-camera-style';

  style.textContent=`
    #retalhos-camera-overlay {
      position:fixed;
      inset:0;
      z-index:99999;
      background:#101510;
      display:flex;
      flex-direction:column;
      color:white;
      font-family:Arial,sans-serif;
    }

    #retalhos-camera-overlay .camera-top {
      min-height:65px;
      display:flex;
      align-items:center;
      justify-content:space-between;
      padding:12px 18px;
      background:#17251c;
    }

    #retalhos-camera-overlay .camera-title {
      font-size:17px;
      font-weight:bold;
      letter-spacing:1px;
    }

    #retalhos-camera-overlay .camera-close {
      border:0;
      background:#ffffff20;
      color:white;
      border-radius:50%;
      width:42px;
      height:42px;
      font-size:25px;
      cursor:pointer;
    }

    #retalhos-camera-overlay .camera-view {
      flex:1;
      min-height:0;
      display:flex;
      align-items:center;
      justify-content:center;
      overflow:hidden;
      background:#000;
    }

    #retalhos-camera-overlay video {
      width:100%;
      height:100%;
      object-fit:cover;
    }

    #retalhos-camera-overlay .camera-bottom {
      min-height:145px;
      display:flex;
      flex-direction:column;
      align-items:center;
      justify-content:center;
      gap:13px;
      background:#17251c;
      padding:15px;
    }

    #retalhos-camera-overlay .camera-shutter {
      width:76px;
      height:76px;
      border-radius:50%;
      border:5px solid white;
      background:#c96d54;
      box-shadow:0 0 0 5px #ffffff35;
      cursor:pointer;
    }

    #retalhos-camera-overlay .camera-shutter:disabled {
      opacity:.45;
      cursor:wait;
    }

    #retalhos-camera-overlay .camera-status {
      font-size:13px;
      color:#e4eadf;
      text-align:center;
      min-height:18px;
    }

    #retalhos-camera-overlay .camera-shutter:active {
      transform:scale(.94);
    }
  `;

  document.head.appendChild(style);

  cameraOverlay=document.createElement('div');
  cameraOverlay.id='retalhos-camera-overlay';

  cameraOverlay.innerHTML=`
    <div class="camera-top">
      <span class="camera-title">RETALHOS · CÂMARA</span>
      <button class="camera-close" id="retalhosCameraClose" aria-label="Fechar">×</button>
    </div>

    <div class="camera-view">
      <video id="retalhosCameraVideo" autoplay muted playsinline></video>
    </div>

    <div class="camera-bottom">
      <button class="camera-shutter" id="retalhosCameraShutter" aria-label="Tirar fotografia"></button>
      <div class="camera-status" id="retalhosCameraStatus">
        A preparar a câmara…
      </div>
    </div>
  `;

  document.body.appendChild(cameraOverlay);

  $('retalhosCameraClose').onclick=stopContinuousCamera;
  $('retalhosCameraShutter').onclick=captureContinuousPhoto;
}

function updateCameraStatus(message) {
  const status=$('retalhosCameraStatus');
  if(status) status.textContent=message;
}

async function startCameraGPS() {
  cameraPosition=null;
  cameraPlace='';
  cameraPlaceId=null;

  cameraGpsPromise=(async()=>{
    const position=await getCurrentPosition();

    if(!position) return null;

    cameraPosition=position;

    const found=await reverseGeocode(position);

    cameraPlace=found.name||'Localização atual';
    cameraPlaceId=found.placeId||null;

    return position;
  })();

  return cameraGpsPromise;
}

async function startContinuousCamera() {
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia) {
    toast('Este dispositivo não permite abrir a câmara nesta aplicação.');
    return;
  }

  try {
    createCameraInterface();

    cameraSessionCount=0;
    cameraBusy=false;

    updateCameraStatus('A abrir a câmara…');

    cameraStream=await navigator.mediaDevices.getUserMedia({
      video:{
        facingMode:{ideal:'environment'}
      },
      audio:false
    });

    if(!cameraOverlay) {
      cameraStream.getTracks().forEach(track=>track.stop());
      cameraStream=null;
      return;
    }

    const video=$('retalhosCameraVideo');
    video.srcObject=cameraStream;

    await video.play();

    // A localização é procurada em segundo plano.
    // Não impede o utilizador de fotografar.
    startCameraGPS();

    updateCameraStatus('Pronta a fotografar.');

  } catch(error) {
    console.error(error);

    stopContinuousCamera();

    if(error.name==='NotAllowedError'||error.name==='PermissionDeniedError') {
      toast('É necessário autorizar o acesso à câmara.');
    } else {
      toast('Não foi possível iniciar a câmara.');
    }
  }
}

function canvasToBlob(canvas) {
  return new Promise((resolve,reject)=>{
    canvas.toBlob(blob=>{
      if(blob) resolve(blob);
      else reject(new Error('Não foi possível criar a fotografia.'));
    },'image/jpeg',0.92);
  });
}

async function captureContinuousPhoto() {
  if(cameraBusy) return;

  const video=$('retalhosCameraVideo');
  const shutter=$('retalhosCameraShutter');

  if(!video||!video.videoWidth||!video.videoHeight) {
    updateCameraStatus('A câmara ainda não está pronta.');
    return;
  }

  cameraBusy=true;
  shutter.disabled=true;

  try {
    const canvas=document.createElement('canvas');

    canvas.width=video.videoWidth;
    canvas.height=video.videoHeight;

    const context=canvas.getContext('2d');

    context.drawImage(video,0,0,canvas.width,canvas.height);

    const blob=await canvasToBlob(canvas);

    const filename='retalho-'+Date.now()+'.jpg';

    const file=new File(
      [blob],
      filename,
      {
        type:'image/jpeg',
        lastModified:Date.now()
      }
    );

    updateCameraStatus('A guardar fotografia…');

    const duplicate=await checkDuplicatePhoto(file);

    if(duplicate.duplicate) {
      updateCameraStatus('Esta fotografia já existe nas tuas Memórias.');
      toast('Esta fotografia já está nas tuas Memórias.');
      return;
    }

    // Não esperamos pelo GPS.
    // Se ainda não chegou, a fotografia fica por localizar.
    const position=cameraPosition;

    const record={
      blob:file,
      place:position
        ? (cameraPlace||'Localização atual')
        : 'Sem localização ou a localizar',
      placeId:position?cameraPlaceId:null,
      createdAt:Date.now(),
      captureDate:Date.now(),
      name:filename,
      fingerprint:duplicate.fingerprint
    };

    if(position) {
      record.lat=position.lat;
      record.lng=position.lng;
    }

    await putMemory(record);

    memories=await allMemories();

    drawMemories();

    cameraSessionCount++;

    const message=cameraSessionCount===1
      ? '1 fotografia guardada.'
      : cameraSessionCount+' fotografias guardadas.';

    updateCameraStatus(message);

    toast(position
      ? 'Fotografia guardada.'
      : 'Fotografia guardada em Sem localização.');

    if(position) {
      map.setView([position.lat,position.lng],13);
    }

  } catch(error) {
    console.error(error);
    updateCameraStatus('Não foi possível guardar. Tenta novamente.');
    toast('Erro ao guardar a fotografia.');
  } finally {
    cameraBusy=false;

    if($('retalhosCameraShutter')) {
      $('retalhosCameraShutter').disabled=false;
    }
  }
}

function stopContinuousCamera() {
  if(cameraStream) {
    cameraStream.getTracks().forEach(track=>track.stop());
    cameraStream=null;
  }

  const video=$('retalhosCameraVideo');

  if(video) {
    video.pause();
    video.srcObject=null;
  }

  if(cameraOverlay) {
    cameraOverlay.remove();
    cameraOverlay=null;
  }

  const style=$('retalhos-camera-style');

  if(style) style.remove();

  cameraBusy=false;
  cameraPosition=null;
  cameraPlace='';
  cameraPlaceId=null;
  cameraGpsPromise=null;
}

window.addEventListener('pagehide',stopContinuousCamera);

  $('save').onclick=async()=>{
    if(!pending.length) {
      toast('Escolhe primeiro uma fotografia.');
      return;
    }

    const typedPlace=$('place').value.trim();
    const manualDate=$('captureDate').value
      ? new Date($('captureDate').value+'T12:00:00').getTime()
      : Date.now();

    let saved=0;
    let duplicates=0;
    let lastPosition=null;

    for(const file of pending) {
      const duplicate=await checkDuplicatePhoto(file);

      if(duplicate.duplicate) {
        duplicates++;
        continue;
      }

      let position=null;
      let positionSource='none';

      try {
        const gps=await exifr.gps(file);
        if(gps&&Number.isFinite(gps.latitude)&&Number.isFinite(gps.longitude)) {
          position={lat:gps.latitude,lng:gps.longitude};
          positionSource='exif';
        }
      } catch(error) {}

      if(!position&&captureSource==='camera'&&cameraPosition) {
        position=cameraPosition;
        positionSource='camera';
      }

      if(!position&&captureSource==='gallery'&&selectedLatLng) {
        position={lat:selectedLatLng.lat,lng:selectedLatLng.lng};
        positionSource='selected';
      }

      const metadata=await getPhotoMetadata(file);
      const exifTimestamp=exifDateToTimestamp(metadata.DateTimeOriginal||metadata.CreateDate);
      const captureDate=exifTimestamp||manualDate;

      const record={
        blob:file,
        place:position
          ? (positionSource==='camera'
              ? (cameraPlace||'Localização atual')
              : (typedPlace||'Lugar por identificar'))
          : 'Sem localização ou a localizar',
        placeId:positionSource==='camera'
          ? cameraPlaceId
          : (positionSource==='selected'?selectedPlaceId:null),
        createdAt:Date.now(),
        captureDate,
        name:file.name,
        fingerprint:duplicate.fingerprint
      };

      if(position) {
        record.lat=position.lat;
        record.lng=position.lng;
        lastPosition=position;
      }

      const id=await putMemory(record);
      memories.push({...record,id});
      saved++;
    }

    closeModal();
    captureSource='gallery';
    cameraPosition=null;
    cameraPlace='';
    cameraPlaceId=null;
    memories=await allMemories();
    geoEnrichmentPromise=null;
    geoProgress='';
    drawMemories();

    if(lastPosition) map.setView([lastPosition.lat,lastPosition.lng],13);

    if(saved&&duplicates) {
      toast(saved+' '+(saved===1?'memória guardada':'memórias guardadas')+' · '+duplicates+' repetida'+(duplicates===1?' ignorada.':'s ignoradas.'));
    } else if(duplicates) {
      toast(duplicates===1?'Esta fotografia já estava nas tuas Memórias.':duplicates+' fotografias repetidas foram ignoradas.');
    } else {
      toast(saved+(saved===1?' memória guardada.':' memórias guardadas.'));
    }
  };

  /* Territórios oficiais: NUTS 2024 e CAOP */
  const NUTS_REGIONS=['Norte','Centro','Oeste e Vale do Tejo','Grande Lisboa','Península de Setúbal','Alentejo','Algarve','Região Autónoma dos Açores','Região Autónoma da Madeira'];
  const DISTRICTS=['Aveiro','Beja','Braga','Bragança','Castelo Branco','Coimbra','Évora','Faro','Guarda','Leiria','Lisboa','Portalegre','Porto','Santarém','Setúbal','Viana do Castelo','Vila Real','Viseu'];
  const AUTONOMOUS=['Região Autónoma dos Açores','Região Autónoma da Madeira'];
  const DISTRICT_REGION={'aveiro':'Centro','beja':'Alentejo','braga':'Norte','braganca':'Norte','castelo branco':'Centro','coimbra':'Centro','evora':'Alentejo','faro':'Algarve','guarda':'Centro','leiria':'Centro','lisboa':'Grande Lisboa','portalegre':'Alentejo','porto':'Norte','santarem':'Oeste e Vale do Tejo','setubal':'Península de Setúbal','viana do castelo':'Norte','vila real':'Norte','viseu':'Centro'};
  const GRANDE_LISBOA=new Set(['amadora','cascais','lisboa','loures','mafra','odivelas','oeiras','sintra','vila franca de xira']);
  const PENINSULA_SETUBAL=new Set(['alcochete','almada','barreiro','moita','montijo','palmela','seixal','sesimbra','setubal']);
  const ALENTEJO_LITORAL=new Set(['alcacer do sal','grandola','santiago do cacem','sines']);
  const OVT_MUNICIPALITIES=new Set(['alcobaca','alenquer','arruda dos vinhos','azambuja','bombarral','cadaval','caldas da rainha','lourinha','nazare','obidos','peniche','sobral de monte agraco','torres vedras','abrantes','alcanena','constancia','entroncamento','ferreira do zezere','macao','ourem','sardoal','tomar','torres novas','vila nova da barquinha','almeirim','alpiarca','benavente','cartaxo','chamusca','coruche','golega','rio maior','salvaterra de magos','santarem']);

  function territoryName(value){return normalizePlace(value).replace(/\s+/g,' ').trim()}
  function isAzores(p){return p.lat>=36.7&&p.lat<=40&&p.lng>=-32&&p.lng<=-24}
  function isMadeira(p){return p.lat>=32&&p.lat<=33.5&&p.lng>=-17.5&&p.lng<=-15.5}
  function isPortugalPosition(p){return (p.lat>=36.8&&p.lat<=42.3&&p.lng>=-9.8&&p.lng<=-6)||(isAzores(p)||isMadeira(p))}
    function municipalityRegion(municipality,district,position){
    if(position&&isAzores(position)) return 'Região Autónoma dos Açores';
    if(position&&isMadeira(position)) return 'Região Autónoma da Madeira';
    const m=territoryName(municipality),d=territoryName(district);
    if(GRANDE_LISBOA.has(m)) return 'Grande Lisboa';
    if(PENINSULA_SETUBAL.has(m)) return 'Península de Setúbal';
    if(ALENTEJO_LITORAL.has(m)) return 'Alentejo';
    if(OVT_MUNICIPALITIES.has(m)) return 'Oeste e Vale do Tejo';
    return DISTRICT_REGION[d]||'';
  }

  function memoryDistrict(memory){
    const p=memoryPosition(memory);
    if(p&&isAzores(p)) return 'Região Autónoma dos Açores';
    if(p&&isMadeira(p)) return 'Região Autónoma da Madeira';
    return memory.districtName||memory.distrito||'';
  }

  function memoryRegion(memory){
    const p=memoryPosition(memory);
    return memory.regionName||municipalityRegion(memory.municipalityName||memory.concelhoName,memoryDistrict(memory),p);
  }

  function memoryMunicipality(memory){return memory.municipalityName||memory.concelhoName||''}
  function unitForMemory(memory){return memoryDistrict(memory)}

  async function loadMunicipalityCatalog(){
    if(municipalityCatalogPromise) return municipalityCatalogPromise;
    municipalityCatalogPromise=(async()=>{
      try{
        const response=await fetch('https://json.geoapi.pt/municipios');
        if(!response.ok) throw new Error('Catálogo geográfico indisponível');
        const data=await response.json();
        let items=Array.isArray(data)?data:(data.municipios||data.items||data.results||data.concelhos||[]);
        if(!Array.isArray(items)&&items&&typeof items==='object') items=Object.values(items);
        municipalityCatalog=[...new Set((items||[]).map(item=>typeof item==='string'?item:(item.concelho||item.municipio||item.nome||item.name||item.designacao||'')).filter(Boolean))].sort((x,y)=>x.localeCompare(y,'pt-PT'));
        return municipalityCatalog;
      }catch(error){municipalityCatalog=[];return []}
    })();
    return municipalityCatalogPromise;
  }

  async function geocodeTerritory(position){
    const response=await fetch('https://json.geoapi.pt/gps/'+position.lat.toFixed(6)+','+position.lng.toFixed(6));
    if(!response.ok) throw new Error('Não foi possível identificar o concelho.');
    const data=await response.json();
    const municipality=data.concelho||data.municipio||'',district=data.distrito||data.district||'';
    if(!municipality&&!district) throw new Error('A resposta geográfica não contém concelho.');
    return {municipalityName:municipality,districtName:district};
  }

  async function enrichTerritories(){
    if(geoEnrichmentPromise) return geoEnrichmentPromise;
    geoEnrichmentPromise=(async()=>{
      const candidates=memories.filter(memory=>{const p=memoryPosition(memory);return p&&!memory.municipalityName&&!memory.concelhoName&&isPortugalPosition(p)});
      const coordinateGroups=new Map();
      candidates.forEach(memory=>{
        const p=memoryPosition(memory),key=p.lat.toFixed(3)+','+p.lng.toFixed(3);
        if(!coordinateGroups.has(key)) coordinateGroups.set(key,{position:p,items:[]});
        coordinateGroups.get(key).items.push(memory);
      });
      const groups=[...coordinateGroups.values()];let completed=0,failed=0;
      for(const group of groups){
        try{
          const result=await geocodeTerritory(group.position);
          for(const memory of group.items){
            const updated={...memory,...result,geoCheckedAt:Date.now()};
            updated.regionName=municipalityRegion(result.municipalityName,result.districtName,group.position);
            await updateMemory(updated);
          }
          completed++;
        }catch(error){failed++}
        geoProgress='A identificar os lugares: '+completed+' de '+groups.length+(failed?' · '+failed+' por identificar':'')+'.';
        if(completed+failed<groups.length) await new Promise(resolve=>setTimeout(resolve,1050));
      }
      memories=await allMemories();
      if($('panel').classList.contains('open')&&$('panelTitle').textContent==='Explorar') renderExplorePanel();
    })();
    return geoEnrichmentPromise;
  }

  function circleMarkup(title,count,total,description){
    const radius=39,circumference=2*Math.PI*radius,percent=total?Math.min(100,count/total*100):0,offset=circumference-circumference*percent/100;
    return '<article class="stats-circle-card"><svg class="stats-circle" viewBox="0 0 100 100" role="img" aria-label="'+escapeHtml(title)+': '+count+' de '+total+'">'+
      '<circle class="track" cx="50" cy="50" r="'+radius+'"></circle><circle class="progress" cx="50" cy="50" r="'+radius+'" stroke-dasharray="'+circumference.toFixed(2)+'" stroke-dashoffset="'+offset.toFixed(2)+'"></circle>'+
      '<text class="number" x="50" y="46">'+count+'</text><text class="fraction" x="50" y="62">de '+total+'</text></svg><div class="stats-circle-title">'+escapeHtml(title)+'</div><div class="stats-circle-sub">'+escapeHtml(description)+'</div></article>';
  }

  function renderExplorePanel(){
    const allYears=[...new Set(memories.map(memory=>dateYear(captureTime(memory))).filter(year=>/^\d{4}$/.test(year)))].sort((a,b)=>Number(b)-Number(a));
    const period=explorePeriod==='all'?'all':(allYears.includes(explorePeriod)?explorePeriod:'all');explorePeriod=period;
    const scoped=period==='all'?memories:memories.filter(memory=>dateYear(captureTime(memory))===period);
    const located=scoped.filter(memory=>memoryPosition(memory)),unlocated=scoped.length-located.length;
    const scopedIds=new Set(scoped.map(memory=>memory.id));
    const places=groupedPlaces().map(group=>({...group,items:group.items.filter(memory=>scopedIds.has(memory.id))})).filter(group=>group.items.length).sort((a,b)=>b.items.length-a.items.length);
    const visitedRegions=new Set(scoped.map(memoryRegion).filter(Boolean));
    const visitedUnits=new Set(scoped.map(unitForMemory).filter(Boolean).map(territoryName));
    const visitedMunicipalities=new Set(scoped.map(memoryMunicipality).filter(Boolean).map(territoryName));
    const missingRegions=NUTS_REGIONS.filter(name=>!visitedRegions.has(name));
    const missingUnits=[...DISTRICTS,...AUTONOMOUS].filter(name=>!visitedUnits.has(territoryName(name)));
    const missingMunicipalities=municipalityCatalog.filter(name=>!visitedMunicipalities.has(territoryName(name)));
    const years=new Map();memories.forEach(memory=>{const year=dateYear(captureTime(memory));years.set(year,(years.get(year)||0)+1)});
    const yearEntries=[...years.entries()].sort((a,b)=>a[0]==='Sem data'?1:b[0]==='Sem data'?-1:Number(b[0])-Number(a[0]));
    const maxPlace=Math.max(1,...places.map(item=>item.items.length)),maxYear=Math.max(1,...yearEntries.map(item=>item[1]));
    const placeRows=places.length?places.slice(0,5).map((group,index)=>'<div class="stats-row"><span class="stats-rank">'+(index+1)+'</span><div class="stats-row-main"><strong>'+escapeHtml(group.place)+'</strong><small>'+group.items.length+(group.items.length===1?' fotografia':' fotografias')+'</small><div class="stats-track"><i style="width:'+Math.round(group.items.length/maxPlace*100)+'%"></i></div></div><span class="stats-row-count">'+group.items.length+'</span></div>').join(''):'<div class="stats-empty">Ainda não há lugares identificados. Quando associares fotografias a locais, os teus lugares começam a aparecer aqui.</div>';
    const yearRows=yearEntries.length?yearEntries.map(([year,count])=>'<div class="stats-row"><div class="stats-row-main"><strong>'+escapeHtml(year)+'</strong><small>'+count+(count===1?' memória':' memórias')+'</small><div class="stats-track"><i style="width:'+Math.round(count/maxYear*100)+'%"></i></div></div><span class="stats-row-count">'+count+'</span></div>').join(''):'<div class="stats-empty">Assim que guardares fotografias, poderás acompanhar a tua história ano após ano.</div>';
    const periodOptions='<option value="all"'+(period==='all'?' selected':'')+'>Desde sempre</option>'+allYears.map(year=>'<option value="'+year+'"'+(period===year?' selected':'')+'>'+year+'</option>').join('');
    const municipalityMissing=municipalityCatalog.length?'<details><summary>Ver os '+missingMunicipalities.length+' concelhos ainda por visitar</summary><div class="municipality-list">'+(missingMunicipalities.length?missingMunicipalities.map(name=>'<span>'+escapeHtml(name)+'</span>').join(''):'<span>Já visitaste todos os concelhos.</span>')+'</div></details>':'<p>Não foi possível carregar a lista completa dos concelhos. As regiões e unidades territoriais continuam disponíveis.</p>';
    const progressStatus=geoProgress||(located.length?'A identificar os concelhos e distritos das fotografias com GPS em Portugal.':'As fotografias com localização serão analisadas quando existirem.');
    $('panelContent').innerHTML='<p class="stats-intro">Cada fotografia é uma pequena parte do teu mundo. Descobre quanto território já faz parte da tua história.</p>'+
      '<div class="stats-period"><label for="statsPeriod">Período das visitas</label><select id="statsPeriod">'+periodOptions+'</select></div>'+
      '<div class="stats-circle-grid">'+circleMarkup('Regiões NUTS II',visitedRegions.size,9,'Portugal · 9 regiões')+circleMarkup('Distritos e Regiões Autónomas',visitedUnits.size,20,'18 distritos + 2 regiões autónomas')+circleMarkup('Concelhos',visitedMunicipalities.size,308,'Cada concelho conta uma vez')+'</div>'+
      '<div class="stats-grid"><article class="stat-card"><div class="stat-icon">▧</div><strong>'+scoped.length+'</strong><span>'+(scoped.length===1?'Fotografia no período':'Fotografias no período')+'</span></article>'+
      '<article class="stat-card"><div class="stat-icon">⌖</div><strong>'+places.length+'</strong><span>'+(places.length===1?'Lugar com memórias':'Lugares com memórias')+'</span></article>'+
      '<article class="stat-card"><div class="stat-icon">◎</div><strong>'+located.length+'</strong><span>'+(located.length===1?'Fotografia com GPS':'Fotografias com GPS')+'</span></article>'+
      '<article class="stat-card"><div class="stat-icon">▱</div><strong>'+unlocated+'</strong><span>'+(unlocated===1?'Por organizar':'Por organizar')+'</span></article></div>'+
      '<h3 class="stats-section-title">O que ainda te falta visitar?</h3>'+
      '<section class="stats-missing"><h4>Regiões por descobrir · '+missingRegions.length+'</h4><div class="stats-missing-list">'+(missingRegions.length?missingRegions.map(name=>'<span>'+escapeHtml(name)+'</span>').join(''):'<span>Já visitaste todas as regiões!</span>')+'</div></section>'+
      '<section class="stats-missing"><h4>Distritos e Regiões Autónomas · '+missingUnits.length+'</h4><div class="stats-missing-list">'+(missingUnits.length?missingUnits.map(name=>'<span>'+escapeHtml(name)+'</span>').join(''):'<span>Já visitaste todas as unidades!</span>')+'</div></section>'+
      '<section class="stats-missing"><h4>Concelhos</h4>'+municipalityMissing+'</section>'+
      '<h3 class="stats-section-title">Os teus lugares mais fotografados</h3>'+placeRows+
      '<h3 class="stats-section-title">A tua história ao longo dos anos</h3>'+yearRows+
      '<div class="stats-status" id="geoStatus">'+escapeHtml(progressStatus)+'</div>'+
      '<p class="stats-footnote">Uma visita conta quando existe pelo menos uma fotografia com localização nesse território. Fotografias repetidas no mesmo concelho não aumentam o progresso. A divisão regional segue a NUTS 2024. A identificação de concelhos em Portugal usa coordenadas GPS e a GEO API PT; os dados geográficos ficam guardados neste dispositivo.</p>';
    $('statsPeriod').onchange=event=>{explorePeriod=event.target.value;renderExplorePanel()};
    if(!loadMunicipalityCatalog.loaded) loadMunicipalityCatalog().then(()=>{
      loadMunicipalityCatalog.loaded=true;
      if($('panel').classList.contains('open')&&$('panelTitle').textContent==='Explorar') renderExplorePanel();
    });
    if(!geoEnrichmentPromise&&located.length) enrichTerritories();
  }

  // =====================================================
  // RETALHOS — MAPAS (LIMPO E FUNCIONAL)
  // Lê apenas memories; nunca altera nem apaga dados.
  // =====================================================

  let mapsTheme = 'antigo';
  let mapsScope = 'world';
  let mapsSelectedPlace = '';
  let mapsInstance = null;
  let mapsLayer = null;
  let mapsUrls = [];

  function mapsFreeUrls() {
    mapsUrls.forEach(url => URL.revokeObjectURL(url));
    mapsUrls = [];
  }

  function mapsPhotoSrc(memory) {
    const blob = photoBlobOf(memory);
    if (typeof blob === 'string') return blob;
    if (!(blob instanceof Blob)) return '';
    const url = URL.createObjectURL(blob);
    mapsUrls.push(url);
    return url;
  }

  function mapsPlaceLabel(memory) {
    return memoryMunicipality(memory) ||
      String(
        memory.place ||
        memory.location ||
        memory.local ||
        memory.municipality ||
        memory.city ||
        'Local por identificar'
      );
  }

  function mapsInPortugal(pos) {
    const continente = pos.lat >= 36.8 && pos.lat <= 42.2 && pos.lng >= -9.6 && pos.lng <= -6.1;
    const acores = pos.lat >= 36.8 && pos.lat <= 39.8 && pos.lng >= -31.4 && pos.lng <= -24.9;
    const madeira = pos.lat >= 32.3 && pos.lat <= 33.2 && pos.lng >= -17.3 && pos.lng <= -16.2;
    return continente || acores || madeira;
  }

  function mapsFilteredList() {
    const list = (Array.isArray(memories) ? memories : [])
      .map(memory => ({
        memory,
        pos: memoryPosition(memory),
        place: mapsPlaceLabel(memory)
      }))
      .filter(item => item.pos && photoBlobOf(item.memory));

    if (mapsScope === 'place' && mapsSelectedPlace) {
      return list.filter(item => item.place === mapsSelectedPlace);
    }
    if (mapsScope === 'portugal') {
      return list.filter(item => mapsInPortugal(item.pos));
    }
    if (mapsScope === 'europe') {
      return list.filter(item =>
        item.pos.lat >= 34 && item.pos.lat <= 72 &&
        item.pos.lng >= -25 && item.pos.lng <= 35
      );
    }
    return list;
  }

  function mapsOpenAt(memory) {
    if (!Array.isArray(memories)) return;
    const idx = memories.indexOf(memory);
    if (idx >= 0) openViewer(memories, idx);
  }

  function mapsDrawMap(items) {
    const box = $('maps-map');
    if (!box) return;

    if (!window.L) {
      box.innerHTML = '<div class="maps-empty">Mapa indisponível sem ligação.</div>';
      return;
    }

    if (!mapsInstance) {
      mapsInstance = L.map(box, { zoomControl: true, preferCanvas: true });
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        { attribution: 'Tiles © Esri' }
      ).addTo(mapsInstance);
      mapsLayer = L.layerGroup().addTo(mapsInstance);
    }

    mapsLayer.clearLayers();

    items.forEach(item => {
      const srcUrl = mapsPhotoSrc(item.memory);
      const icon = L.divIcon({
        className: 'maps-pin',
        html: `<div class="maps-pin-img"><img src="${escapeHtml(srcUrl)}" alt=""></div>`,
        iconSize: [52, 52],
        iconAnchor: [26, 26]
      });

      const marker = L.marker([item.pos.lat, item.pos.lng], { icon })
        .bindTooltip(escapeHtml(item.place));
      marker.on('click', () => mapsOpenAt(item.memory));
      marker.addTo(mapsLayer);
    });

    if (items.length > 1) {
      const bounds = L.latLngBounds(items.map(i => [i.pos.lat, i.pos.lng]));
      mapsInstance.fitBounds(bounds, { padding: [32, 32], maxZoom: mapsScope === 'world' ? 5 : 10 });
    } else if (items.length === 1) {
      mapsInstance.setView([items[0].pos.lat, items[0].pos.lng], mapsScope === 'place' ? 11 : 7);
    } else if (mapsScope === 'portugal') {
      mapsInstance.setView([39.5, -8], 6);
    } else if (mapsScope === 'europe') {
      mapsInstance.setView([50, 12], 4);
    } else {
      mapsInstance.setView([39.5, -8], 3);
    }

    setTimeout(() => { if (mapsInstance) mapsInstance.invalidateSize(); }, 120);
  }

  function mapsDrawGallery(items) {
    const grid = $('maps-gallery');
    if (!grid) return;

    if (!items.length) {
      grid.innerHTML = '<div class="maps-empty">Sem fotografias com localização para este filtro.</div>';
      return;
    }

    grid.innerHTML = items.map((item, i) => {
      const srcUrl = mapsPhotoSrc(item.memory);
      return `
        <button type="button" class="maps-thumb" data-maps-idx="${i}">
          <img src="${escapeHtml(srcUrl)}" alt="${escapeHtml(item.place)}" loading="lazy">
          <span>${escapeHtml(item.place)}</span>
        </button>
      `;
    }).join('');

    grid.querySelectorAll('[data-maps-idx]').forEach(btn => {
      btn.onclick = () => mapsOpenAt(items[Number(btn.dataset.mapsIdx)].memory);
    });
  }

  function mapsRefresh() {
    mapsFreeUrls();
    const items = mapsFilteredList();
    const root = $('maps-root');
    if (root) root.dataset.theme = mapsTheme;

    const countEl = $('maps-count');
    if (countEl) {
      countEl.textContent = items.length + (items.length === 1 ? ' fotografia' : ' fotografias');
    }

    $('panelContent')?.querySelectorAll('.maps-theme-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.theme === mapsTheme);
    });

    mapsDrawMap(items);
    mapsDrawGallery(items);
  }

  function renderMapsPanel() {
    const content = $('panelContent');
    if (!content) return;

    mapsFreeUrls();
    if (mapsInstance) {
      mapsInstance.remove();
      mapsInstance = null;
      mapsLayer = null;
    }

    const places = [...new Set(mapsFilteredList().map(i => i.place))]
      .sort((a, b) => a.localeCompare(b, 'pt-PT'));

    const allPlaces = [...new Set(
      (Array.isArray(memories) ? memories : [])
        .filter(m => memoryPosition(m) && photoBlobOf(m))
        .map(m => mapsPlaceLabel(m))
    )].sort((a, b) => a.localeCompare(b, 'pt-PT'));

    content.innerHTML = `
      <div id="maps-root" class="maps-box" data-theme="${mapsTheme}">
        <div class="maps-themes">
          <button type="button" class="maps-theme-btn" data-theme="antigo"><span>📜</span>Antigo</button>
          <button type="button" class="maps-theme-btn" data-theme="desenho"><span>✏️</span>Desenho</button>
          <button type="button" class="maps-theme-btn" data-theme="pintura"><span>🎨</span>Pintura</button>
          <button type="button" class="maps-theme-btn" data-theme="anos60"><span>🌼</span>Anos 60</button>
        </div>

        <div class="maps-bar">
          <select id="maps-scope" aria-label="Abrangência do mapa">
            <option value="world">Mundo</option>
            <option value="europe">Europa</option>
            <option value="portugal">Portugal</option>
            <option value="place">Localidade</option>
          </select>

          <select id="maps-place" aria-label="Escolher localidade" ${mapsScope === 'place' ? '' : 'hidden'}>
            <option value="">Todas as localidades</option>
            ${allPlaces.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('')}
          </select>

          <span id="maps-count" class="maps-count"></span>
        </div>

        <div id="maps-map" class="maps-map"></div>

        <h3 class="maps-sub">Retalhos no mapa</h3>
        <div id="maps-gallery" class="maps-gallery"></div>
      </div>
    `;

    if (!$('maps-css')) {
      const style = document.createElement('style');
      style.id = 'maps-css';
      style.textContent = `
        .maps-box { padding: 14px; border-radius: 14px; transition: background .2s, color .2s; }
        .maps-themes { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 14px; }
        .maps-theme-btn { border: 1px solid var(--border, #ccc); border-radius: 10px; padding: 10px 4px; background: var(--card, #fff); color: inherit; font-size: 11px; cursor: pointer; }
        .maps-theme-btn span { display: block; font-size: 18px; margin-bottom: 4px; }
        .maps-theme-btn.active { border-color: var(--accent, #b58b55); background: var(--accent-soft, #eee5d8); font-weight: 600; }
        .maps-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 12px; }
        .maps-bar select { padding: 9px 10px; border-radius: 9px; border: 1px solid var(--border, #ccc); background: var(--card, #fff); color: inherit; }
        .maps-count { font-size: 12px; opacity: .75; margin-left: auto; }
        .maps-map { width: 100%; height: 360px; border-radius: 12px; overflow: hidden; background: #ddd; }
        .maps-pin { background: none; border: none; }
        .maps-pin-img { width: 48px; height: 48px; border: 2px solid #fff; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 8px #0007; }
        .maps-pin-img img { width: 100%; height: 100%; object-fit: cover; }
        .maps-sub { margin: 18px 0 10px; font-size: 15px; }
        .maps-gallery { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
        .maps-thumb { border: 0; padding: 0; background: none; color: inherit; text-align: left; cursor: pointer; min-width: 0; }
        .maps-thumb img { display: block; width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 9px; }
        .maps-thumb span { display: block; font-size: 11px; padding-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .maps-empty { grid-column: 1 / -1; padding: 24px 10px; text-align: center; opacity: .7; font-size: 13px; }

        .maps-box[data-theme="antigo"] { background: #e8dcc0; color: #493a29; }
        .maps-box[data-theme="antigo"] img { filter: sepia(.75) contrast(.92) saturate(.8); }
        .maps-box[data-theme="antigo"] .leaflet-tile-pane { filter: sepia(.6) contrast(.95); }

        .maps-box[data-theme="desenho"] { background: #f4f1ea; color: #2b2b2b; }
        .maps-box[data-theme="desenho"] img { filter: saturate(.65) contrast(1.2) brightness(1.05); }
        .maps-box[data-theme="desenho"] .leaflet-tile-pane { filter: grayscale(.7) contrast(1.25) brightness(1.08); }

        .maps-box[data-theme="pintura"] { background: #e6dfd5; color: #362f2d; }
        .maps-box[data-theme="pintura"] img { filter: saturate(1.3) contrast(.92); }
        .maps-box[data-theme="pintura"] .leaflet-tile-pane { filter: saturate(1.25); }

        .maps-box[data-theme="anos60"] { background: #f0dfb8; color: #604b36; }
        .maps-box[data-theme="anos60"] img { filter: sepia(.35) saturate(1.45) contrast(.92); }
        .maps-box[data-theme="anos60"] .leaflet-tile-pane { filter: sepia(.35) saturate(1.35); }

        @media (max-width: 420px) {
          .maps-gallery { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .maps-map { height: 300px; }
        }
      `;
      document.head.appendChild(style);
    }

    content.querySelectorAll('.maps-theme-btn').forEach(btn => {
      btn.onclick = () => {
        mapsTheme = btn.dataset.theme;
        mapsRefresh();
      };
    });

    const scopeEl = $('maps-scope');
    const placeEl = $('maps-place');
    scopeEl.value = mapsScope;
    placeEl.value = mapsSelectedPlace;

    scopeEl.onchange = () => {
      mapsScope = scopeEl.value;
      placeEl.hidden = mapsScope !== 'place';
      mapsRefresh();
    };

    placeEl.onchange = () => {
      mapsSelectedPlace = placeEl.value;
      mapsRefresh();
    };

    mapsRefresh();
  }

  // =========================
  // PERFIL PESSOAL RETALHOS
  // =========================

  function getProfileData() {
    try {
      return JSON.parse(localStorage.getItem('retalhos-profile-v1')) || {};
    } catch (error) {
      return {};
    }
  }

  function saveProfileData(data) {
    try {
      localStorage.setItem('retalhos-profile-v1', JSON.stringify(data));
      return true;
    } catch (error) {
      toast('Não foi possível guardar. A fotografia poderá ser demasiado grande.');
      return false;
    }
  }

  function updateProfileButton() {
    const button = $('profileBtn');
    if (!button) return;
    const profile = getProfileData();
    const photo = profile.photo || '';
    button.innerHTML = photo
      ? `<img src="${escapeHtml(photo)}" alt="Perfil">`
      : 'R';
  }

  function profileStatistics() {
    const places = groupedPlaces();

    const municipalities = new Set(
      memories.map(memory => memoryMunicipality(memory))
        .filter(Boolean)
        .map(name => territoryName(name))
    );

    const countries = new Set(
      memories.map(memory =>
        memory.countryName || memory.country || ''
      ).filter(Boolean)
    );

    if (!countries.size && memories.some(memory => {
      const position = memoryPosition(memory);
      return position && isPortugalPosition(position);
    })) {
      countries.add('Portugal');
    }

    return {
      memories: memories.length,
      places: places.length,
      municipalities: municipalities.size,
      countries: countries.size
    };
  }

  function renderProfilePanel() {
    const profile = getProfileData();
    const name = profile.name || '';
    const description = profile.description || '';
    const photo = profile.photo || '';
    const stats = profileStatistics();

    updateProfileButton();

    const initials = name.trim()
      ? escapeHtml(name.trim().charAt(0).toUpperCase())
      : 'R';

    $('panelContent').innerHTML = `
      <section class="profile-page">

        <div class="profile-cover">
          <div class="profile-cover-decoration">R</div>
          <span class="profile-kicker">RETALHOS · IDENTIDADE</span>
          <h2>O mundo feito<br>de memórias.</h2>
          <p>Cada lugar guarda uma história.<br>Este é o teu mundo.</p>
        </div>

        <div class="profile-main">

          <div class="profile-avatar-area">
            <div class="profile-avatar">
              ${photo
                ? `<img src="${escapeHtml(photo)}" alt="Fotografia de perfil">`
                : `<span>${initials}</span>`
              }
            </div>
          </div>

          <div class="profile-identity">
            <h2>${escapeHtml(name || 'O teu nome')}</h2>
            <p>${escapeHtml(description || 'As minhas viagens, os meus lugares e as minhas memórias.')}</p>
            <button class="profile-edit-button" id="editProfile">
              Editar perfil
            </button>
          </div>

          <div class="profile-stats">
            <div class="profile-stat">
              <strong>${stats.memories}</strong>
              <span>Memórias</span>
            </div>
            <div class="profile-stat">
              <strong>${stats.places}</strong>
              <span>Lugares</span>
            </div>
            <div class="profile-stat">
              <strong>${stats.municipalities}</strong>
              <span>Concelhos</span>
            </div>
            <div class="profile-stat">
              <strong>${stats.countries}</strong>
              <span>Países</span>
            </div>
          </div>

          <div class="profile-manifesto">
            <span class="profile-manifesto-label">A FILOSOFIA RETALHOS</span>
            <h3>Não colecionamos fotografias.<br>Guardamos pedaços de vida.</h3>
            <p>
              Um mapa feito de momentos, pessoas e lugares.
              Porque o mundo que conhecemos é feito das memórias
              que deixamos em cada canto.
            </p>
          </div>

          <p class="profile-footer">RETALHOS · O MUNDO FEITO DE MEMÓRIAS</p>

        </div>
      </section>
    `;

    $('editProfile').onclick = renderProfileEditor;
  }

  function renderProfileEditor() {
    const profile = getProfileData();

    $('panelContent').innerHTML = `
      <section class="profile-editor">

        <p class="profile-editor-intro">
          Este espaço é teu. Escolhe a fotografia, o nome e as palavras
          que te representam.
        </p>

        <label class="profile-photo-picker" for="profilePhotoInput">
          <span>＋</span>
          Escolher fotografia de perfil
        </label>
        <input id="profilePhotoInput" type="file" accept="image/*" hidden>

        <label class="field" for="profileName">O teu nome</label>
        <input
          id="profileName"
          type="text"
          maxlength="50"
          placeholder="Como queres aparecer?"
          value="${escapeHtml(profile.name || '')}"
        >

        <label class="field" for="profileDescription">Uma pequena apresentação</label>
        <textarea
          id="profileDescription"
          maxlength="180"
          rows="4"
          placeholder="Conta um pouco sobre ti..."
        >${escapeHtml(profile.description || '')}</textarea>

        <div class="profile-editor-actions">
          <button class="secondary" id="cancelProfile">Cancelar</button>
          <button class="primary" id="saveProfile">Guardar perfil</button>
        </div>

      </section>
    `;

    $('profilePhotoInput').onchange = event => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;

      if (!file.type.startsWith('image/')) {
        toast('Escolhe uma imagem válida.');
        return;
      }

      const image = new Image();
      const reader = new FileReader();

      reader.onload = () => {
        image.onload = () => {
          const canvas = document.createElement('canvas');
          const maxSize = 600;
          const ratio = Math.min(1, maxSize / Math.max(image.width, image.height));

          canvas.width = Math.round(image.width * ratio);
          canvas.height = Math.round(image.height * ratio);

          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0, canvas.width, canvas.height);

          const data = canvas.toDataURL('image/jpeg', 0.82);
          const current = getProfileData();
          current.photo = data;

          if (saveProfileData(current)) {
            updateProfileButton();
            toast('Fotografia de perfil guardada.');
          }
        };

        image.src = reader.result;
      };

      reader.readAsDataURL(file);
    };

    $('saveProfile').onclick = () => {
      const current = getProfileData();

      current.name = $('profileName').value.trim();
      current.description = $('profileDescription').value.trim();

      if (saveProfileData(current)) {
        renderProfilePanel();
        toast('Perfil guardado.');
      }
    };

    $('cancelProfile').onclick = renderProfilePanel;
  }

  function renderShopPanel() {
    const categories = [
      { id: 'all', label: 'Tudo' },
      { id: 'posters', label: 'Pósteres' },
      { id: 'albuns', label: 'Cadernos e postais' },
      { id: 'digital', label: 'Digital' }
    ];

    const filtered = shopCategory === 'all'
      ? SHOP_PRODUCTS
      : SHOP_PRODUCTS.filter(item => item.category === shopCategory);

    const activeProduct = SHOP_PRODUCTS.find(item => item.id === shopSelectedId) || SHOP_PRODUCTS[0];
    if (!activeProduct.formats[shopFormatIndex]) shopFormatIndex = 0;
    const unitPrice = activeProduct.basePrice + (activeProduct.formatPrices[shopFormatIndex] || 0);
    const totalPrice = shopCart.reduce((sum, entry) => sum + entry.price * entry.qty, 0);
    const totalCount = shopCart.reduce((sum, entry) => sum + entry.qty, 0);

    $('panelContent').innerHTML = `
      <div class="shop-hero">
        <span class="shop-kicker">RETALHOS · EDIÇÕES E MEMÓRIAS</span>
        <h3>Transforma os teus lugares em objetos duradouros.</h3>
        <p>Tens atualmente ${memories.length} ${memories.length === 1 ? 'memória guardada' : 'memórias guardadas'} neste dispositivo para inspirar as tuas edições.</p>
      </div>

      <div class="shop-filters" role="tablist" aria-label="Categorias da loja">
        ${categories.map(cat => `
          <button type="button" class="shop-filter ${shopCategory === cat.id ? 'active' : ''}" data-shop-cat="${cat.id}">
            ${escapeHtml(cat.label)}
          </button>
        `).join('')}
      </div>

      <div class="shop-grid">
        ${filtered.map(product => `
          <article class="shop-card">
            <div>
              <span class="shop-tag">${escapeHtml(product.tag)}</span>
              <h4>${escapeHtml(product.name)}</h4>
              <p>${escapeHtml(product.description)}</p>
            </div>
            <div class="shop-card-foot">
              <strong class="shop-price">${product.basePrice} €</strong>
              <button type="button" class="shop-add-btn" data-shop-select="${product.id}">Personalizar</button>
            </div>
          </article>
        `).join('')}
      </div>

      <div class="shop-customizer">
        <h4>Personalizar · ${escapeHtml(activeProduct.name)}</h4>
        <label class="field" for="shopFormatSelect" style="margin-top:0">Formato ou variante</label>
        <select id="shopFormatSelect" class="shop-format-select">
          ${activeProduct.formats.map((fmt, idx) => `
            <option value="${idx}" ${idx === shopFormatIndex ? 'selected' : ''}>${escapeHtml(fmt)}</option>
          `).join('')}
        </select>
        <button type="button" class="primary" id="shopAddToCart" style="width:100%">
          Adicionar ao saco · ${unitPrice} €
        </button>
      </div>

      <div class="shop-cart">
        <h4>Saco (${totalCount})</h4>
        ${shopCart.length
          ? shopCart.map((entry, idx) => `
              <div class="shop-cart-row">
                <div>
                  <strong>${escapeHtml(entry.name)}</strong><br>
                  <span style="color:var(--muted)">${escapeHtml(entry.format)} · ${entry.qty}×</span>
                </div>
                <div style="display:flex;align-items:center;gap:8px">
                  <strong>${entry.price * entry.qty} €</strong>
                  <button type="button" class="shop-remove-btn" data-shop-remove="${idx}">Remover</button>
                </div>
              </div>
            `).join('') + `
              <div class="shop-cart-row" style="font-weight:bold;padding-top:12px">
                <span>Total estimado</span>
                <span>${totalPrice} €</span>
              </div>
              <button type="button" class="secondary" id="shopClearCart" style="width:100%;margin-top:10px">Limpar saco</button>
            `
          : '<p style="color:var(--muted);font-size:12px;margin:0">Ainda não adicionaste artigos ao saco.</p>'
        }
      </div>
    `;

    $('panelContent').querySelectorAll('[data-shop-cat]').forEach(btn => {
      btn.onclick = () => {
        shopCategory = btn.dataset.shopCat;
        renderShopPanel();
      };
    });

    $('panelContent').querySelectorAll('[data-shop-select]').forEach(btn => {
      btn.onclick = () => {
        shopSelectedId = btn.dataset.shopSelect;
        shopFormatIndex = 0;
        renderShopPanel();
      };
    });

    const formatSelect = $('shopFormatSelect');
    if (formatSelect) {
      formatSelect.onchange = () => {
        shopFormatIndex = Number(formatSelect.value) || 0;
        renderShopPanel();
      };
    }

    const addBtn = $('shopAddToCart');
    if (addBtn) {
      addBtn.onclick = () => {
        const formatLabel = activeProduct.formats[shopFormatIndex] || '';
        const existing = shopCart.find(item => item.id === activeProduct.id && item.format === formatLabel);
        if (existing) {
          existing.qty += 1;
        } else {
          shopCart.push({
            id: activeProduct.id,
            name: activeProduct.name,
            format: formatLabel,
            price: unitPrice,
            qty: 1
          });
        }
        toast('Adicionado ao saco.');
        renderShopPanel();
      };
    }

    $('panelContent').querySelectorAll('[data-shop-remove]').forEach(btn => {
      btn.onclick = () => {
        shopCart.splice(Number(btn.dataset.shopRemove), 1);
        renderShopPanel();
      };
    });

    const clearBtn = $('shopClearCart');
    if (clearBtn) {
      clearBtn.onclick = () => {
        shopCart = [];
        renderShopPanel();
      };
    }
  }

  function showPanel(tab) {
    $('map-wrap').style.display='none';
    $('panel').classList.add('open');

    const titles={
      memories:'As minhas memórias',
      explore:'Explorar',
      maps:'Os teus mapas',
      profile:'O meu perfil',
      shop:'A loja'
    };

    $('panelTitle').textContent=titles[tab]||'Retalhos';

    if(tab==='memories') {
      galleryUrls.forEach(url=>URL.revokeObjectURL(url));
      galleryUrls=[];

      const unlocated=unlocatedMemories();
      const places=groupedPlaces().sort((a,b)=>a.place.localeCompare(b.place,'pt-PT'));

      $('panelContent').innerHTML=
        '<div class="unlocated-folder" id="unlocatedFolder"><span class="folder-icon">▱</span><span><strong>Sem localização ou a localizar</strong><small>'+
        unlocated.length+(unlocated.length===1?' fotografia por organizar':' fotografias por organizar')+
        '</small></span></div>'+
        (places.length?'<div class="photo-grid">'+places.map(group=>
          '<article class="memory-card" data-place-key="'+escapeHtml(group.key)+'" style="cursor:pointer">'+
          '<img data-place-photo="'+escapeHtml(group.key)+'" alt=""><div class="memory-info"><strong>'+
          escapeHtml(group.place)+'</strong>'+group.items.length+(group.items.length===1?' memória':' memórias')+
          '</div></article>').join('')+'</div>':
          '<div class="empty-gallery">Ainda não há álbuns com localização.</div>');

      $('unlocatedFolder').onclick=renderUnlocatedFolder;

      places.forEach(group=>{
        const image=[...$('panelContent').querySelectorAll('[data-place-photo]')].find(el=>el.dataset.placePhoto===group.key);
        const blob=photoBlobOf(group.latest);
        if(image&&blob instanceof Blob) {
          const url=URL.createObjectURL(blob);
          galleryUrls.push(url);
          image.src=url;
        }
      });

      $('panelContent').querySelectorAll('[data-place-key]')
        .forEach(card=>card.onclick=()=>showPlaceGallery(card.dataset.placeKey));

    } else if(tab==='explore') {

      renderExplorePanel();

    } else if(tab==='maps') {

      renderMapsPanel();

    } else if(tab==='profile') {

      renderProfilePanel();

    } else if(tab==='shop') {

      renderShopPanel();

    } else {

      $('panelContent').innerHTML=
        '<div class="empty-gallery"><strong>Retalhos</strong><br>'+
        'O mundo feito de memórias.<br><br>'+
        memories.length+' memórias guardadas neste dispositivo.</div>';
    }
  }

  function returnToMap() {
    if (mapsInstance) {
      mapsInstance.remove();
      mapsInstance = null;
      mapsLayer = null;
    }
    mapsFreeUrls();
    $('panel').classList.remove('open');
    $('map-wrap').style.display='block';
    document.querySelectorAll('.nav-item').forEach(button=>button.classList.remove('active'));
    document.querySelector('[data-tab="map"]').classList.add('active');
    setTimeout(()=>map.invalidateSize(),100);
  }

  $('closePanel').onclick=returnToMap;

  document.querySelectorAll('.nav-item[data-tab]').forEach(button=>{
    button.onclick=()=>{
      document.querySelectorAll('.nav-item').forEach(item=>item.classList.remove('active'));
      button.classList.add('active');
      if(button.dataset.tab==='map') returnToMap();
      else showPanel(button.dataset.tab);
    };
  });

  /* O botão R do cabeçalho continua a abrir o Perfil */
  $('profileBtn').onclick=()=>{
    document.querySelectorAll('.nav-item').forEach(item=>item.classList.remove('active'));
    showPanel('profile');
  };

  updateProfileButton();

  $('zoomIn').onclick=()=>map.zoomIn();
  $('zoomOut').onclick=()=>map.zoomOut();
  $('homeBtn').onclick=()=>map.setView([39.55,-8.0],6);

  $('locate').onclick=()=>{
    if(!navigator.geolocation) {
      toast('Localização indisponível neste dispositivo.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      position=>map.setView([position.coords.latitude,position.coords.longitude],13),
      ()=>toast('Não foi possível obter a localização.')
    );
  };

  (async()=>{
    try {
      await openDB();
      memories=await allMemories();
      initMap();
      drawMemories();
    } catch(error) {
      console.error(error);
      toast('Não foi possível iniciar o armazenamento local.');
    }
  })();
})();
