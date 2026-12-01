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
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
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
      $('modal').classList.add('open');$('locationNote').textContent =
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
    } else $('viewerImage').removeAttribute('src');$('viewerDate').textContent=formatDate(captureTime(memory));
    $('viewerPrev').style.visibility=viewerItems.length>1?'visible':'hidden';$('viewerNext').style.visibility=viewerItems.length>1?'visible':'hidden';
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
  };$('viewerNext').onclick=()=>{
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
    $('panel').classList.add('open');$('panelTitle').textContent=group.place;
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
    });$('panelContent').querySelectorAll('[data-delete]').forEach(button=>{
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
      $('panel').classList.remove('open');$('map-wrap').style.display='block';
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
    $('fileInput').value=''; $('place').value='';$('captureDate').value=localToday();
    $('placeSuggestions').style.display='none';$('preview').style.display='none';
    if(previewUrl) {URL.revokeObjectURL(previewUrl);previewUrl=null}
    $('locationNote').textContent='Podes guardar sem localização e organizá-la mais tarde na pasta “Sem localização ou a localizar”.';
    $('modal').classList.add('open');
  }

  function closeModal() {
    $('modal').classList.remove('open'); choosingOnMap=false;
  }

  function openAddChoice() { $('addChoice').classList.add('open'); }$('addBtn').onclick=openAddChoice;
  $('firstAdd').onclick=openAddChoice;
  $('closeAddChoice').onclick=()=>$('addChoice').classList.remove('open');$('addFromGallery').onclick=()=>{ $('addChoice').classList.remove('open'); openModal('gallery');$('fileInput').click(); };
  $('addFromCamera').onclick=()=>{$('addChoice').classList.remove('open');
    startContinuousCamera();
  };
  $('choosePhoto').onclick=()=>$('fileInput').click();$('cancel').onclick=closeModal;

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
      $('modal').classList.add('open');$('locationNote').textContent='A obter a localização do momento…';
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

    const
