(() => {
  const $ = id => document.getElementById(id);
 let map, db, memories=[], pending=[], selectedLatLng=null, selectedPlaceId=null;
let choosingOnMap=false, assigningOnMap=false, previewUrl=null, galleryUrls=[], markerUrls=[], searchTimer=null;
let captureSource="gallery", cameraPosition=null, cameraPlace="", cameraPlaceId=null, cameraCountry="";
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

  function cleanCountryName(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function normalizeCountryKey(value) {
    return normalizePlace(cleanCountryName(value));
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
          country:cleanCountryName(p.country||''),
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
          country:cleanCountryName(a.country||''),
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
      if (movingOnMap) {
        moveSelectedLatLng = event.latlng;
        moveSelectedPlaceId = null;
        movingOnMap = false;
        ensureMoveInterface();
        if (!$('movePlaceInput').value.trim()) {
          $('movePlaceInput').value = 'Local escolhido no mapa';
        }
        $('moveLocationNote').textContent = 'Novo local escolhido no mapa (' +
          event.latlng.lat.toFixed(4) + ', ' + event.latlng.lng.toFixed(4) + '). Podes ajustar o nome e guardar.';
        $('moveModal').classList.add('open');
        toast('Local escolhido no mapa.');
        return;
      }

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


  // =====================================
  // MOVER / REATRIBUIR MEMÓRIAS DE LOCAL
  // =====================================
  let movingMemories = [];
  let moveSelectedLatLng = null;
  let moveSelectedPlaceId = null;
  let movingOnMap = false;
  let placeSelectionMode = false;
  let moveSearchTimer = null;
  let moveSearchController = null;

  function ensureMoveInterface() {
    if ($('moveModal')) return;

    if (!$('retalhos-move-style')) {
      const style = document.createElement('style');
      style.id = 'retalhos-move-style';
      style.textContent = `
  .stats-circle-grid {
    display: grid !important;
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 12px !important;
    margin-bottom: 14px !important;
  }

        #moveModal {
          position: fixed;
          inset: 0;
          z-index: 1300;
          background: rgba(16, 28, 22, 0.52);
          backdrop-filter: blur(4px);
          display: none;
          align-items: flex-end;
          justify-content: center;
        }
        #moveModal.open {
          display: flex;
        }
        .move-sheet {
          width: 100%;
          max-width: 600px;
          background: var(--cream, #F7F5EE);
          color: var(--green, #234233);
          border-radius: 26px 26px 0 0;
          padding: 24px 20px max(26px, env(safe-area-inset-bottom));
          max-height: 88dvh;
          overflow-y: auto;
          box-shadow: 0 -10px 35px rgba(16, 28, 22, 0.22);
        }
        .move-sheet h2 {
          font-family: Georgia, serif;
          font-size: 23px;
          font-weight: normal;
          margin: 0 0 6px;
        }
        .move-card-actions {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          margin-top: 9px;
        }
        .move-button {
          border: 1px solid var(--line, #CBD8C9);
          border-radius: 9px;
          background: var(--sage-light, #DCE8D9);
          color: var(--green, #234233);
          padding: 7px 9px;
          font-size: 11px;
          font-weight: bold;
        }
        .move-card-actions .delete-button {
          margin-top: 0;
        }
        .place-batch-bar {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          align-items: center;
          padding: 11px 12px;
          margin-bottom: 14px;
          background: var(--paper, #FFFDF9);
          border: 1px solid var(--line, #CBD8C9);
          border-radius: 15px;
        }
        .place-batch-bar .secondary,
        .place-batch-bar .primary {
          padding: 9px 12px;
          font-size: 12px;
        }
        .place-batch-count {
          width: 100%;
          font-size: 11px;
          color: var(--muted, #6C7D6F);
        }
        .memory-card.is-selectable {
          outline: 2px solid transparent;
        }
        .memory-card.is-checked {
          outline: 2px solid var(--terra, #C96D54);
        }
        .move-check {
          position: absolute;
          right: 8px;
          top: 8px;
          z-index: 3;
          width: 22px;
          height: 22px;
          accent-color: var(--terra, #C96D54);
          cursor: pointer;
        }
      `;
      document.head.appendChild(style);
    }

    const modal = document.createElement('div');
    modal.id = 'moveModal';
    modal.innerHTML = `
      <div class="move-sheet" role="dialog" aria-modal="true" aria-labelledby="moveModalTitle">
        <h2 id="moveModalTitle">Mover fotografia</h2>
        <p class="sheet-description" id="moveModalDesc">
          Escolhe o novo local nas sugestões ou toca no mapa para o definir.
        </p>
        <label class="field" for="movePlaceInput">Novo local</label>
        <input id="movePlaceInput" type="text" placeholder="Ex.: Praia das Rocas, Figueiró dos Vinhos…">
        <div id="movePlaceSuggestions" class="suggestions"></div>
        <div class="location-note" id="moveLocationNote">
          Pesquisa um local ou usa o botão abaixo para escolher diretamente no mapa.
        </div>
        <div class="sheet-actions">
          <button type="button" class="secondary" id="movePickOnMap">Escolher no mapa</button>
        </div>
        <div class="sheet-actions">
          <button type="button" class="secondary" id="moveCancelBtn">Cancelar</button>
          <button type="button" class="primary" id="moveConfirmBtn">Guardar novo local</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    $('moveCancelBtn').onclick = closeMoveModal;

    $('movePickOnMap').onclick = () => {
      if (!movingMemories.length) {
        toast('Nenhuma fotografia selecionada para mover.');
        return;
      }
      $('moveModal').classList.remove('open');
      $('panel').classList.remove('open');
      $('map-wrap').style.display = 'block';
      movingOnMap = true;
      toast('Toca no mapa no novo local pretendido.');
    };

    const input = $('movePlaceInput');
    input.addEventListener('input', () => {
      moveSelectedLatLng = null;
      moveSelectedPlaceId = null;
      clearTimeout(moveSearchTimer);

      if (moveSearchController) {
        moveSearchController.abort();
        moveSearchController = null;
      }

      const query = input.value.trim();
      const box = $('movePlaceSuggestions');
      if (query.length < 3) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }

      moveSearchTimer = setTimeout(async () => {
        const searchedText = query;
        const controller = new AbortController();
        moveSearchController = controller;
        box.innerHTML = '<button type="button" disabled>A procurar locais…</button>';
        box.style.display = 'block';

        try {
          const results = await searchPlaces(searchedText, controller.signal);
          if ($('movePlaceInput').value.trim() !== searchedText) return;
          box.innerHTML = '';

          if (!results.length) {
            box.innerHTML = '<button type="button" disabled>Não encontrámos esse local. Tenta outra pesquisa ou escolhe no mapa.</button>';
            box.style.display = 'block';
            return;
          }

          results.forEach(result => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = result.context ? result.name + ' · ' + result.context : result.name;
            btn.onclick = () => {
              $('movePlaceInput').value = result.name;
              moveSelectedLatLng = { lat: result.lat, lng: result.lng };
              moveSelectedPlaceId = result.placeId || null;
              box.style.display = 'none';
              $('moveLocationNote').textContent = 'Novo local selecionado: ' + btn.textContent;
              if (map) map.setView([moveSelectedLatLng.lat, moveSelectedLatLng.lng], 14);
            };
            box.appendChild(btn);
          });
          box.style.display = 'block';
        } catch (error) {
          if (error.name === 'AbortError') return;
          box.innerHTML = '<button type="button" disabled>Pesquisa temporariamente indisponível. Escolhe no mapa.</button>';
          box.style.display = 'block';
        }
      }, 650);
    });

    $('moveConfirmBtn').onclick = async () => {
      if (!movingMemories.length) {
        closeMoveModal();
        return;
      }
      if (!moveSelectedLatLng || !Number.isFinite(Number(moveSelectedLatLng.lat)) || !Number.isFinite(Number(moveSelectedLatLng.lng))) {
        toast('Escolhe primeiro um local nas sugestões ou no mapa.');
        return;
      }

      const typed = $('movePlaceInput').value.trim();
      const targetPlace = typed || 'Lugar por identificar';
      const count = movingMemories.length;

      for (const target of movingMemories) {
        const current = memories.find(m => Number(m.id) === Number(target.id)) || target;
        const updated = { ...current };
        updated.place = targetPlace;
        updated.placeId = moveSelectedPlaceId || null;
        updated.lat = Number(moveSelectedLatLng.lat);
        updated.lng = Number(moveSelectedLatLng.lng);
        delete updated.municipalityName;
        delete updated.concelhoName;
        delete updated.districtName;
        delete updated.distrito;
        delete updated.regionName;
        delete updated.countryName;
        delete updated.country;
        delete updated.geoCheckedAt;
        await updateMemory(updated);
      }

      const previousKey = currentPlaceKey;
      closeMoveModal();
      placeSelectionMode = false;

      memories = await allMemories();
      geoEnrichmentPromise = null;
      geoProgress = '';
      drawMemories();
      if (map) map.setView([Number(moveSelectedLatLng.lat), Number(moveSelectedLatLng.lng)], 13);

      toast(count === 1
        ? 'Fotografia movida para ' + targetPlace + '.'
        : count + ' fotografias movidas para ' + targetPlace + '.');

      const stillExists = previousKey && groupedPlaces().some(g => g.key === previousKey);
      if (stillExists) {
        $('map-wrap').style.display = 'none';
        $('panel').classList.add('open');
        const refreshedGroup = groupedPlaces().find(g => g.key === previousKey);
        $('panelTitle').textContent = refreshedGroup ? refreshedGroup.place : 'Memórias';
        renderPlaceGallery(previousKey);
      } else {
        showPanel('memories');
      }
    };
  }

  function openMoveModal(itemsToMove, suggestedPlace = '') {
    if (!itemsToMove || !itemsToMove.length) {
      toast('Seleciona primeiro pelo menos uma fotografia.');
      return;
    }
    ensureMoveInterface();
    movingMemories = [...itemsToMove];
    moveSelectedLatLng = null;
    moveSelectedPlaceId = null;
    movingOnMap = false;

    $('moveModalTitle').textContent = movingMemories.length === 1
      ? 'Mover fotografia'
      : 'Mover ' + movingMemories.length + ' fotografias';
    $('moveModalDesc').textContent = movingMemories.length === 1
      ? 'Escolhe o novo local para esta fotografia nas sugestões ou no mapa.'
      : 'Escolhe o novo local para estas ' + movingMemories.length + ' fotografias nas sugestões ou no mapa.';
    $('movePlaceInput').value = suggestedPlace;
    $('movePlaceSuggestions').style.display = 'none';
    $('movePlaceSuggestions').innerHTML = '';
    $('moveLocationNote').textContent = 'Pesquisa um local ou toca em “Escolher no mapa”.';
    $('moveModal').classList.add('open');
  }

  function closeMoveModal() {
    movingOnMap = false;
    movingMemories = [];
    moveSelectedLatLng = null;
    moveSelectedPlaceId = null;
    if (moveSearchController) {
      moveSearchController.abort();
      moveSearchController = null;
    }
    if ($('moveModal')) {
      $('moveModal').classList.remove('open');
    }
  }

  function renderPlaceGallery(key) {
    const group=groupedPlaces().find(item=>item.key===key);
    const items=group?sortedNewest(group.items):[];
    galleryUrls.forEach(url=>URL.revokeObjectURL(url)); galleryUrls=[];
    if(!items.length) placeSelectionMode=false;

    const years=new Map();
    items.forEach(memory=>{
      const year=dateYear(captureTime(memory));
      if(!years.has(year)) years.set(year,[]);
      years.get(year).push(memory);
    });

    const batchToolbar = items.length
      ? '<div class="place-batch-bar">' +
          '<button type="button" class="secondary" id="togglePlaceSelect">' +
            (placeSelectionMode ? 'Cancelar seleção' : 'Selecionar várias') +
          '</button>' +
          (placeSelectionMode
            ? '<button type="button" class="secondary" id="selectAllPlacePhotos">Selecionar todas</button>' +
              '<button type="button" class="primary" id="moveSelectedPlacePhotos">Mover selecionadas</button>' +
              '<span class="place-batch-count" id="placeSelectedCount">0 selecionadas</span>'
            : '') +
        '</div>'
      : '';

    $('panelContent').innerHTML=items.length
      ? '<div class="place-count">'+items.length+(items.length===1?' memória deste local':' memórias deste local')+'</div>'+
        batchToolbar +
        [...years.entries()].map(([year,yearItems])=>
          '<section><h3 class="year-heading">'+escapeHtml(year)+'</h3><div class="photo-grid">'+
          yearItems.map(memory=>{
            const index=items.findIndex(item=>item.id===memory.id);
            const checkboxHtml = placeSelectionMode
              ? '<input class="move-check" type="checkbox" data-place-check value="'+memory.id+'" aria-label="Selecionar fotografia">'
              : '';
            return '<article class="memory-card memory-photo'+(placeSelectionMode?' is-selectable':'')+'" data-view-index="'+index+'" data-card-id="'+memory.id+'">'+
              checkboxHtml +
              '<img data-photo="'+memory.id+'" alt=""><span class="photo-date">'+formatDate(captureTime(memory))+'</span>'+
              '<div class="memory-info"><strong>'+escapeHtml(memory.place||group.place)+'</strong>'+
              '<div class="move-card-actions">'+
              '<button type="button" class="move-button" data-move="'+memory.id+'">Mover local</button>'+
              '<button type="button" class="delete-button" data-delete="'+memory.id+'">Apagar memória</button>'+
              '</div></div></article>';
          }).join('')+'</div></section>'
        ).join('')
      : '<div class="empty-gallery">Ainda não há fotografias neste local.</div>';

    items.forEach(memory=>{
      const image=$('panelContent').querySelector('[data-photo="'+memory.id+'"]');
      const blob=photoBlobOf(memory);
      if(image&&blob instanceof Blob) {const url=URL.createObjectURL(blob);galleryUrls.push(url);image.src=url}
    });

    const syncSelectionUi = () => {
      const checks=[...$('panelContent').querySelectorAll('[data-place-check]')];
      const checkedIds=new Set(checks.filter(c=>c.checked).map(c=>Number(c.value)));
      $('panelContent').querySelectorAll('[data-card-id]').forEach(card=>{
        card.classList.toggle('is-checked',checkedIds.has(Number(card.dataset.cardId)));
      });
      const countLabel=$('placeSelectedCount');
      if(countLabel) {
        countLabel.textContent=checkedIds.size+(checkedIds.size===1?' fotografia selecionada':' fotografias selecionadas');
      }
      const allBtn=$('selectAllPlacePhotos');
      if(allBtn) {
        const allChecked=checks.length>0&&checks.every(c=>c.checked);
        allBtn.textContent=allChecked?'Desmarcar todas':'Selecionar todas';
      }
    };

    if($('togglePlaceSelect')) {
      $('togglePlaceSelect').onclick=()=>{
        placeSelectionMode=!placeSelectionMode;
        renderPlaceGallery(key);
      };
    }

    if($('selectAllPlacePhotos')) {
      $('selectAllPlacePhotos').onclick=()=>{
        const checks=[...$('panelContent').querySelectorAll('[data-place-check]')];
        const allChecked=checks.length>0&&checks.every(c=>c.checked);
        checks.forEach(c=>{c.checked=!allChecked});
        syncSelectionUi();
      };
    }

    if($('moveSelectedPlacePhotos')) {
      $('moveSelectedPlacePhotos').onclick=()=>{
        const ids=[...$('panelContent').querySelectorAll('[data-place-check]:checked')].map(c=>Number(c.value));
        if(!ids.length) {
          toast('Seleciona primeiro as fotografias que queres mover.');
          return;
        }
        const selectedItems=items.filter(m=>ids.includes(Number(m.id)));
        openMoveModal(selectedItems,'');
      };
    }

    $('panelContent').querySelectorAll('[data-place-check]').forEach(check=>{
      check.onclick=e=>e.stopPropagation();
      check.onchange=syncSelectionUi;
    });

    $('panelContent').querySelectorAll('[data-view-index]').forEach(card=>{
      card.onclick=event=>{
        if(event.target.closest('[data-delete],[data-move],input[type="checkbox"]')) return;
        if(placeSelectionMode) {
          const cb=card.querySelector('[data-place-check]');
          if(cb) {cb.checked=!cb.checked;syncSelectionUi();}
          return;
        }
        openViewer(items,Number(card.dataset.viewIndex));
      };
    });

    $('panelContent').querySelectorAll('[data-move]').forEach(button=>{
      button.onclick=event=>{
        event.stopPropagation();
        const id=Number(button.dataset.move);
        const target=items.find(m=>Number(m.id)===id);
        if(target) openMoveModal([target],'');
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
        const updated={...memory,place,placeId:selectedPlaceId||null,lat:selectedLatLng.lat,lng:selectedLatLng.lng};
        delete updated.municipalityName;
        delete updated.concelhoName;
        delete updated.districtName;
        delete updated.distrito;
        delete updated.regionName;
        delete updated.countryName;
        delete updated.country;
        delete updated.geoCheckedAt;
        await updateMemory(updated);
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
    captureSource=source; cameraPosition=null; cameraPlace=''; cameraPlaceId=null; cameraCountry='';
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
        cameraPlace=found.name; cameraPlaceId=found.placeId; cameraCountry=found.country||'';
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
    const fallbackCountry = isPortugalPosition(position) ? 'Portugal' : '';
    let name = 'Localização atual';
    let country = fallbackCountry;
    let placeId = null;

    try {
      const url='https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=14&lat='+position.lat+'&lon='+position.lng+'&accept-language=pt-PT';
      const response=await fetch(url);
      if(response.ok) {
        const data=await response.json(),a=data.address||{};
        name=a.village||a.town||a.city||a.hamlet||a.suburb||a.neighbourhood||a.municipality||data.name||name;
        country=cleanCountryName(a.country||'')||fallbackCountry;
        placeId=data.osm_id?String(data.osm_type||'place')+'-'+data.osm_id:null;
      }
    } catch(error) {}

    if(!country) {
      try {
        const photonUrl='https://photon.komoot.io/reverse?lang=pt&lat='+encodeURIComponent(position.lat)+'&lon='+encodeURIComponent(position.lng);
        const pResp=await fetch(photonUrl);
        if(pResp.ok) {
          const pData=await pResp.json();
          const props=pData.features?.[0]?.properties||{};
          if(name==='Localização atual') {
            name=props.name||props.locality||props.city||props.county||name;
          }
          country=cleanCountryName(props.country||'')||fallbackCountry;
        }
      } catch(error) {}
    }

    return {name,country,placeId};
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
  cameraCountry='';

  cameraGpsPromise=(async()=>{
    const position=await getCurrentPosition();

    if(!position) return null;

    cameraPosition=position;

    const found=await reverseGeocode(position);

    cameraPlace=found.name||'Localização atual';
    cameraPlaceId=found.placeId||null;
    cameraCountry=found.country||'';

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
      const inferredCountry=cameraCountry||(isPortugalPosition(position)?'Portugal':'');
      if(inferredCountry) record.countryName=inferredCountry;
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
  cameraCountry='';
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
        if(positionSource==='camera'&&cameraCountry) {
          record.countryName=cameraCountry;
        } else if(isPortugalPosition(position)) {
          record.countryName='Portugal';
        }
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
    cameraCountry='';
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

  const PLACE_COUNTRY_HINTS = [
    { terms: ['nantes', 'clisson', 'saint-nazaire', 'saint nazaire', 'paris', 'franca', 'france'], country: 'França' },
    { terms: ['merida', 'mérida', 'caceres', 'cáceres', 'salamanca', 'madrid', 'sevilha', 'sevilla', 'barcelona', 'espanha', 'spain'], country: 'Espanha' },
    { terms: ['marrocos', 'morocco', 'marraquexe', 'marrakech', 'casablanca', 'rabat', 'fez', 'tanger', 'tânger'], country: 'Marrocos' },
    { terms: ['praga', 'prague', 'chequia', 'czechia', 'republica checa', 'república checa'], country: 'Chéquia' },
    { terms: ['portugal', 'lisboa', 'porto', 'coimbra', 'faro', 'braga', 'aveiro', 'leiria', 'viseu', 'evora', 'évora', 'setubal', 'setúbal', 'santarem', 'santarém', 'funchal', 'ponta delgada', 'angra do heroismo', 'sintra', 'cascais', 'almeida', 'penacova', 'caldas da rainha', 'sao martinho do porto', 'são martinho do porto'], country: 'Portugal' }
  ];

  function inferCountryFromPlace(placeText){
    const norm = normalizePlace(placeText || '');
    if(!norm) return '';
    for(const entry of PLACE_COUNTRY_HINTS){
      if(entry.terms.some(term => {
        const cleanTerm = normalizePlace(term);
        return norm === cleanTerm || norm.includes(cleanTerm);
      })){
        return entry.country;
      }
    }
    return '';
  }

  function memoryCountry(memory){
    const explicit=cleanCountryName(memory.countryName||memory.country||'');
    if(explicit) return explicit;
    const p=memoryPosition(memory);
    if(p&&isPortugalPosition(p)) return 'Portugal';
    const byPlace=inferCountryFromPlace(memory.place||'');
    if(byPlace) return byPlace;
    return '';
  }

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
    return {municipalityName:municipality,districtName:district,countryName:isPortugalPosition(position)?'Portugal':''};
  }

  async function enrichTerritories(){
    if(geoEnrichmentPromise) return geoEnrichmentPromise;
    geoEnrichmentPromise=(async()=>{
      const candidates=memories.filter(memory=>{
        const missingCountry=!cleanCountryName(memory.countryName||memory.country||'') && Boolean(memoryCountry(memory));
        if(missingCountry) return true;
        const p=memoryPosition(memory);
        if(!p) return false;
        const missingPt=isPortugalPosition(p)&&!memory.municipalityName&&!memory.concelhoName;
        const missingGeoCountry=!cleanCountryName(memory.countryName||memory.country||'');
        return missingPt||missingGeoCountry;
      });
      const coordinateGroups=new Map();
      candidates.forEach(memory=>{
        const p=memoryPosition(memory),key=p.lat.toFixed(3)+','+p.lng.toFixed(3);
        if(!coordinateGroups.has(key)) coordinateGroups.set(key,{position:p,items:[]});
        coordinateGroups.get(key).items.push(memory);
      });
      for(const memory of candidates){
        if(!memoryPosition(memory) && !cleanCountryName(memory.countryName||memory.country||'')){
          const inferred = inferCountryFromPlace(memory.place||'');
          if(inferred){
            await updateMemory({...memory, countryName: inferred, geoCheckedAt: Date.now()});
          }
        }
      }
      const groups=[...coordinateGroups.values()];let completed=0,failed=0;
      for(const group of groups){
        const hasPt=isPortugalPosition(group.position);
        const needsPt=hasPt&&group.items.some(m=>!m.municipalityName&&!m.concelhoName);
        const needsCountry=group.items.some(m=>!cleanCountryName(m.countryName||m.country||''));
        let resolvedPt=null,resolvedCountry='';
        try{
          if(needsPt){
            resolvedPt=await geocodeTerritory(group.position);
            resolvedCountry=resolvedPt.countryName||(hasPt?'Portugal':'');
          } else if(hasPt){
            resolvedCountry='Portugal';
          }
          if(needsCountry&&!resolvedCountry){
            const rev=await reverseGeocode(group.position);
            resolvedCountry=rev.country||'';
          }
          if(resolvedPt||resolvedCountry){
            for(const memory of group.items){
              const updated={...memory,geoCheckedAt:Date.now()};
              if(resolvedPt){
                updated.municipalityName=resolvedPt.municipalityName;
                updated.districtName=resolvedPt.districtName;
                updated.regionName=municipalityRegion(resolvedPt.municipalityName,resolvedPt.districtName,group.position);
              } else if(hasPt&&!memory.regionName){
                const reg=municipalityRegion(memory.municipalityName||memory.concelhoName,memoryDistrict(memory),group.position);
                if(reg) updated.regionName=reg;
              }
              if(resolvedCountry&&!cleanCountryName(memory.countryName||memory.country||'')){
                updated.countryName=resolvedCountry;
              }
              await updateMemory(updated);
            }
            completed++;
          } else {
            failed++;
          }
        }catch(error){failed++}
        geoProgress='A identificar os lugares e países: '+completed+' de '+groups.length+(failed?' · '+failed+' por identificar':'')+'.';
        if(completed+failed<groups.length) await new Promise(resolve=>setTimeout(resolve,1050));
      }
      if(!groups.length) geoProgress='Territórios e países atualizados neste dispositivo.';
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
    const countryBuckets=new Map();
    scoped.forEach(memory=>{
      const country=memoryCountry(memory);
      if(!country) return;
      const key=normalizeCountryKey(country);
      if(!countryBuckets.has(key)) countryBuckets.set(key,{name:country,count:0,places:new Set()});
      const entry=countryBuckets.get(key);
      entry.count++;
      const placeLabel=cleanCountryName(memory.place||'');
      if(placeLabel&&normalizePlace(placeLabel)!=='sem localizacao ou a localizar'&&normalizePlace(placeLabel)!=='lugar por identificar') {
        entry.places.add(normalizePlace(placeLabel));
      }
    });
    const countries=[...countryBuckets.values()].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'pt-PT'));
    const missingRegions=NUTS_REGIONS.filter(name=>!visitedRegions.has(name));
    const missingUnits=[...DISTRICTS,...AUTONOMOUS].filter(name=>!visitedUnits.has(territoryName(name)));
    const missingMunicipalities=municipalityCatalog.filter(name=>!visitedMunicipalities.has(territoryName(name)));
    const years=new Map();memories.forEach(memory=>{const year=dateYear(captureTime(memory));years.set(year,(years.get(year)||0)+1)});
    const yearEntries=[...years.entries()].sort((a,b)=>a[0]==='Sem data'?1:b[0]==='Sem data'?-1:Number(b[0])-Number(a[0]));
    const maxCountry=Math.max(1,...countries.map(item=>item.count)),maxPlace=Math.max(1,...places.map(item=>item.items.length)),maxYear=Math.max(1,...yearEntries.map(item=>item[1]));
    const countryRows=countries.length?countries.map((item,index)=>'<div class="stats-row"><span class="stats-rank">'+(index+1)+'</span><div class="stats-row-main"><strong>'+escapeHtml(item.name)+'</strong><small>'+item.count+(item.count===1?' fotografia':' fotografias')+(item.places.size?' · '+item.places.size+(item.places.size===1?' local':' locais'):'')+'</small><div class="stats-track"><i style="width:'+Math.round(item.count/maxCountry*100)+'%"></i></div></div><span class="stats-row-count">'+item.count+'</span></div>').join(''):'<div class="stats-empty">Ainda não há países identificados nas fotografias com localização. Quando guardares ou enriqueceres memórias com GPS, os países aparecem aqui.</div>';
    const placeRows=places.length?places.slice(0,5).map((group,index)=>'<div class="stats-row"><span class="stats-rank">'+(index+1)+'</span><div class="stats-row-main"><strong>'+escapeHtml(group.place)+'</strong><small>'+group.items.length+(group.items.length===1?' fotografia':' fotografias')+'</small><div class="stats-track"><i style="width:'+Math.round(group.items.length/maxPlace*100)+'%"></i></div></div><span class="stats-row-count">'+group.items.length+'</span></div>').join(''):'<div class="stats-empty">Ainda não há lugares identificados. Quando associares fotografias a locais, os teus lugares começam a aparecer aqui.</div>';
    const yearRows=yearEntries.length?yearEntries.map(([year,count])=>'<div class="stats-row"><div class="stats-row-main"><strong>'+escapeHtml(year)+'</strong><small>'+count+(count===1?' memória':' memórias')+'</small><div class="stats-track"><i style="width:'+Math.round(count/maxYear*100)+'%"></i></div></div><span class="stats-row-count">'+count+'</span></div>').join(''):'<div class="stats-empty">Assim que guardares fotografias, poderás acompanhar a tua história ano após ano.</div>';
    const periodOptions='<option value="all"'+(period==='all'?' selected':'')+'>Desde sempre</option>'+allYears.map(year=>'<option value="'+year+'"'+(period===year?' selected':'')+'>'+year+'</option>').join('');
    const municipalityMissing=municipalityCatalog.length?'<details><summary>Ver os '+missingMunicipalities.length+' concelhos ainda por visitar</summary><div class="municipality-list">'+(missingMunicipalities.length?missingMunicipalities.map(name=>'<span>'+escapeHtml(name)+'</span>').join(''):'<span>Já visitaste todos os concelhos.</span>')+'</div></details>':'<p>Não foi possível carregar a lista completa dos concelhos. As regiões e unidades territoriais continuam disponíveis.</p>';
    const progressStatus=geoProgress||(located.length?'A identificar os países, concelhos e distritos das fotografias com GPS.':'As fotografias com localização serão analisadas quando existirem.');
    if (!$('retalhos-explore-grid-style')) {
      const s = document.createElement('style');
      s.id = 'retalhos-explore-grid-style';
      s.textContent = `.stats-circle-grid { display: grid !important; grid-template-columns: repeat(2, minmax(0, 1fr)) !important; gap: 12px !important; margin-bottom: 14px !important; }`;
      document.head.appendChild(s);
    }
    $('panelContent').innerHTML='<p class="stats-intro">Cada fotografia é uma pequena parte do teu mundo. Descobre quanto território já faz parte da tua história.</p>'+
      '<div class="stats-period"><label for="statsPeriod">Período das visitas</label><select id="statsPeriod">'+periodOptions+'</select></div>'+
      '<div class="stats-circle-grid">'+circleMarkup('Países',countries.length,195,'Países visitados')+circleMarkup('Regiões NUTS II',visitedRegions.size,9,'Portugal · 9 regiões')+circleMarkup('Distritos e Regiões Autónomas',visitedUnits.size,20,'18 distritos + 2 regiões autónomas')+circleMarkup('Concelhos',visitedMunicipalities.size,308,'Cada concelho conta uma vez')+'</div>'+
      '<div class="stats-grid"><article class="stat-card"><div class="stat-icon">◐</div><strong>'+countries.length+'</strong><span>'+(countries.length===1?'País no período':'Países no período')+'</span></article>'+
      '<article class="stat-card"><div class="stat-icon">⌖</div><strong>'+places.length+'</strong><span>'+(places.length===1?'Lugar com memórias':'Lugares com memórias')+'</span></article>'+
      '<article class="stat-card"><div class="stat-icon">◎</div><strong>'+located.length+'</strong><span>'+(located.length===1?'Fotografia com GPS':'Fotografias com GPS')+'</span></article>'+
      '<article class="stat-card"><div class="stat-icon">▱</div><strong>'+unlocated+'</strong><span>'+(unlocated===1?'Por organizar':'Por organizar')+'</span></article></div>'+
      '<h3 class="stats-section-title">Os teus países</h3>'+countryRows+
      '<h3 class="stats-section-title">O que ainda te falta visitar?</h3>'+
      '<section class="stats-missing"><h4>Regiões por descobrir · '+missingRegions.length+'</h4><div class="stats-missing-list">'+(missingRegions.length?missingRegions.map(name=>'<span>'+escapeHtml(name)+'</span>').join(''):'<span>Já visitaste todas as regiões!</span>')+'</div></section>'+
      '<section class="stats-missing"><h4>Distritos e Regiões Autónomas · '+missingUnits.length+'</h4><div class="stats-missing-list">'+(missingUnits.length?missingUnits.map(name=>'<span>'+escapeHtml(name)+'</span>').join(''):'<span>Já visitaste todas as unidades!</span>')+'</div></section>'+
      '<section class="stats-missing"><h4>Concelhos</h4>'+municipalityMissing+'</section>'+
      '<h3 class="stats-section-title">Os teus lugares mais fotografados</h3>'+placeRows+
      '<h3 class="stats-section-title">A tua história ao longo dos anos</h3>'+yearRows+
      '<div class="stats-status" id="geoStatus">'+escapeHtml(progressStatus)+' <button type="button" class="secondary" id="retryGeoBtn" style="margin-left:8px;padding:4px 10px;font-size:11px;">Atualizar países e territórios</button></div>'+
      '<p class="stats-footnote">Uma visita conta quando existe pelo menos uma fotografia com localização nesse território. Fotografias repetidas no mesmo concelho não aumentam o progresso. A divisão regional segue a NUTS 2024. A identificação de concelhos em Portugal usa coordenadas GPS e a GEO API PT; os países usam coordenadas GPS/geocodificação e os dados geográficos ficam guardados neste dispositivo.</p>';
    $('statsPeriod').onchange=event=>{explorePeriod=event.target.value;renderExplorePanel()};
    if($('retryGeoBtn')) {
      $('retryGeoBtn').onclick=async()=>{
        geoEnrichmentPromise=null;
        geoProgress='A atualizar países e territórios…';
        renderExplorePanel();
        await enrichTerritories();
      };
    }
    if(!loadMunicipalityCatalog.loaded) loadMunicipalityCatalog().then(()=>{
      loadMunicipalityCatalog.loaded=true;
      if($('panel').classList.contains('open')&&$('panelTitle').textContent==='Explorar') renderExplorePanel();
    });
    if(!geoEnrichmentPromise&&located.length) enrichTerritories();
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
        normalizeCountryKey(memoryCountry(memory))
      ).filter(Boolean)
    );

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


  function formatBytes(bytes) {
    const value=Number(bytes)||0;
    if(value<1024) return value+' B';
    if(value<1024*1024) return (value/1024).toFixed(1).replace('.',',')+' KB';
    return (value/(1024*1024)).toFixed(1).replace('.',',')+' MB';
  }

  function downloadBlob(blob,filename) {
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url; link.download=filename;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),4000);
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result);
      reader.onerror=()=>reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  function dataUrlToBlob(dataUrl) {
    const parts=String(dataUrl||'').split(',');
    if(parts.length<2) throw new Error('Fotografia inválida na cópia.');
    const mime=(parts[0].match(/data:([^;]+)/)||[])[1]||'image/jpeg';
    const binary=atob(parts.slice(1).join(','));
    const bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
    return new Blob([bytes],{type:mime});
  }

  async function exportBackup() {
    const totalBytes=memories.reduce((sum,memory)=>{
      const blob=photoBlobOf(memory);
      return sum+(blob instanceof Blob?blob.size:0);
    },0);
    const estimated=Math.ceil(totalBytes*1.37)+1024;
    const warning='Vais descarregar uma cópia com '+memories.length+' memórias. Tamanho estimado: '+formatBytes(estimated)+'. Guarda o ficheiro num sítio seguro: inclui fotografias e localizações.';
    if(!confirm(warning+'\n\nContinuar?')) return;
    try {
      toast('A preparar a cópia de segurança…');
      const exported=[];
      for(const memory of memories) {
        const blob=photoBlobOf(memory);
        const copy={...memory};
        delete copy.blob; delete copy.photoBlob; delete copy.imageBlob; delete copy.photo; delete copy.image;
        copy.photo=blob instanceof Blob ? {
          name:memory.name||'fotografia.jpg',
          type:blob.type||'image/jpeg',
          size:blob.size,
          dataUrl:await blobToDataUrl(blob)
        } : null;
        exported.push(copy);
      }
      const backup={
        app:'Retalhos',version:1,exportedAt:new Date().toISOString(),
        profile:getProfileData(),memories:exported
      };
      const blob=new Blob([JSON.stringify(backup)],{type:'application/json'});
      downloadBlob(blob,'retalhos-copia-'+new Date().toISOString().slice(0,10)+'.json');
      toast('Cópia descarregada: '+formatBytes(blob.size)+'.');
    } catch(error) {
      console.error(error);
      toast('Não foi possível criar a cópia de segurança.');
    }
  }

  async function importBackup(file) {
    if(!file) return;
    try {
      if(file.size>250*1024*1024 && !confirm('Esta cópia tem '+formatBytes(file.size)+'. Importar pode demorar e ocupar muito espaço. Continuar?')) return;
      const backup=JSON.parse(await file.text());
      if(!backup || backup.app!=='Retalhos' || !Array.isArray(backup.memories)) {
        toast('Este ficheiro não é uma cópia válida dos Retalhos.');
        return;
      }
      if(!confirm('Importar '+backup.memories.length+' memórias desta cópia? Fotografias repetidas serão ignoradas.')) return;
      let imported=0,duplicates=0,failed=0;
      for(const item of backup.memories) {
        try {
          if(!item.photo?.dataUrl) {failed++;continue}
          const blob=dataUrlToBlob(item.photo.dataUrl);
          const duplicate=await checkDuplicatePhoto(blob);
          if(duplicate.duplicate) {duplicates++;continue}
          const record={...item,blob,name:item.name||item.photo.name||'fotografia.jpg',fingerprint:item.fingerprint||duplicate.fingerprint};
          delete record.id; delete record.photo;
          const id=await putMemory(record);
          memories.push({...record,id});
          imported++;
        } catch(error) {failed++}
      }
      if(backup.profile && Object.keys(backup.profile).length && confirm('A cópia também traz o perfil. Queres restaurar esse perfil?')) {
        saveProfileData(backup.profile); updateProfileButton();
      }
      memories=await allMemories();
      geoEnrichmentPromise=null; geoProgress='';
      drawMemories();
      toast(imported+' memórias importadas'+(duplicates?' · '+duplicates+' repetidas ignoradas':'')+(failed?' · '+failed+' falharam':'')+'.');
      showPanel('shop');
    } catch(error) {
      console.error(error);
      toast('Não foi possível importar esta cópia.');
    }
  }

  function loadPosterImage(blob) {
    return new Promise((resolve,reject)=>{
      const url=URL.createObjectURL(blob);
      const image=new Image();
      image.onload=()=>{URL.revokeObjectURL(url);resolve(image)};
      image.onerror=error=>{URL.revokeObjectURL(url);reject(error)};
      image.src=url;
    });
  }

  function drawCover(ctx,image,x,y,width,height) {
    const scale=Math.max(width/image.naturalWidth,height/image.naturalHeight);
    const sw=width/scale,sh=height/scale;
    const sx=(image.naturalWidth-sw)/2,sy=(image.naturalHeight-sh)/2;
    ctx.drawImage(image,sx,sy,sw,sh,x,y,width,height);
  }

  async function downloadPoster(group) {
    try {
      toast('A gerar o poster de '+group.place+'…');
      const canvas=document.createElement('canvas');
      canvas.width=1200; canvas.height=1600;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#F3EAD8'; ctx.fillRect(0,0,1200,1600);
      ctx.strokeStyle='#C96D54'; ctx.lineWidth=6; ctx.strokeRect(48,48,1104,1504);
      ctx.strokeStyle='#234233'; ctx.lineWidth=2; ctx.strokeRect(72,72,1056,1456);
      ctx.fillStyle='#C96D54'; ctx.textAlign='center';
      ctx.font='700 34px Arial'; ctx.fillText('RETALHOS · POSTER',600,145);
      ctx.fillStyle='#234233'; ctx.font='72px Georgia';
      const words=String(group.place).split(/\s+/); const lines=[]; let line='';
      words.forEach(word=>{
        const test=line?line+' '+word:word;
        if(ctx.measureText(test).width>980&&line){lines.push(line);line=word}else line=test;
      });
      if(line)lines.push(line);
      lines.slice(0,3).forEach((text,index)=>ctx.fillText(text,600,245+index*82));
      const top=245+Math.min(lines.length,3)*82+35;
      const photos=group.items.slice(0,4);
      const gap=28,left=110,areaWidth=980,areaHeight=1120-top;
      const cols=photos.length===1?1:2,rows=Math.ceil(photos.length/cols)||1;
      const cellW=(areaWidth-gap*(cols-1))/cols,cellH=(areaHeight-gap*(rows-1))/rows;
      for(let i=0;i<photos.length;i++) {
        const blob=photoBlobOf(photos[i]);
        const x=left+(i%cols)*(cellW+gap),y=top+Math.floor(i/cols)*(cellH+gap);
        ctx.fillStyle='#FFFDF9'; ctx.fillRect(x-10,y-10,cellW+20,cellH+20);
        if(blob instanceof Blob) {
          try {drawCover(ctx,await loadPosterImage(blob),x,y,cellW,cellH)}
          catch(error) {ctx.fillStyle='#DCE8D9';ctx.fillRect(x,y,cellW,cellH)}
        }
      }
      const dates=group.items.map(captureTime).filter(Boolean).sort((a,b)=>a-b);
      ctx.fillStyle='#234233'; ctx.font='36px Georgia';
      ctx.fillText(group.items.length+(group.items.length===1?' fotografia':' fotografias'),600,1395);
      ctx.fillStyle='#6C7D6F'; ctx.font='30px Arial';
      ctx.fillText(dates.length?formatDate(dates[0])+(dates.length>1?' — '+formatDate(dates[dates.length-1]):''):'',600,1450);
      ctx.font='700 28px Arial'; ctx.fillStyle='#C96D54';
      ctx.fillText('O MUNDO FEITO DE MEMÓRIAS',600,1510);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!blob) throw new Error('PNG não gerado');
      const slug=normalizePlace(group.place).replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'lugar';
      downloadBlob(blob,'retalhos-poster-'+slug+'.png');
      toast('Poster PNG descarregado.');
    } catch(error) {
      console.error(error);
      toast('Não foi possível gerar o poster.');
    }
  }

  function drawVintageMap(ctx) {
    // pergaminho
    const grad=ctx.createRadialGradient(600,760,200,600,800,1100);
    grad.addColorStop(0,'#EFDCB4'); grad.addColorStop(0.7,'#E3C893'); grad.addColorStop(1,'#C9A86B');
    ctx.fillStyle=grad; ctx.fillRect(0,0,1200,1600);
    for (let i=0;i<2600;i++) {
      ctx.fillStyle='rgba(120,85,40,'+(Math.random()*0.08)+')';
      ctx.fillRect(Math.random()*1200,Math.random()*1600,2.4,2.4);
    }
    // moldura ornamentada simples
    ctx.strokeStyle='#7A5A2E'; ctx.lineWidth=10; ctx.strokeRect(34,34,1132,1532);
    ctx.lineWidth=3; ctx.strokeRect(58,58,1084,1484);
    ctx.fillStyle='#5C421F'; ctx.textAlign='center';
    ctx.font='64px Georgia'; ctx.fillText('P O R T U G A L',600,150);
    ctx.font='italic 30px Georgia'; ctx.fillText('· retalhos de uma vida ·',600,198);
    // contorno real simplificado de Portugal continental (lng,lat)
    const outline=[[-8.87,41.87],[-8.80,41.55],[-8.68,41.15],[-8.64,40.95],[-8.90,40.60],[-8.88,40.15],[-9.42,38.78],[-9.50,38.45],[-9.33,38.20],[-8.90,37.95],[-8.87,37.45],[-8.95,37.02],[-8.60,37.02],[-8.25,37.08],[-7.95,37.02],[-7.55,37.15],[-7.40,37.20],[-7.45,37.55],[-7.30,37.90],[-7.15,38.20],[-7.05,38.60],[-6.95,39.05],[-7.25,39.45],[-7.10,39.80],[-7.35,40.05],[-6.85,40.35],[-6.70,40.75],[-6.85,41.10],[-7.10,41.35],[-7.45,41.65],[-7.80,41.85],[-8.20,41.95],[-8.60,42.05],[-8.87,41.87]];
    const px=lng=>600+((lng+9.7)/3.4)*520;
    const py=lat=>300+((42.3-lat)/5.6)*1180;
    ctx.beginPath();
    outline.forEach((c,i)=>{ const x=px(c[0]),y=py(c[1]); i?ctx.lineTo(x,y):ctx.moveTo(x,y); });
    ctx.closePath();
    ctx.fillStyle='#E8D3A2'; ctx.fill();
    ctx.strokeStyle='#6B4E24'; ctx.lineWidth=5; ctx.stroke();
    ctx.save(); ctx.clip();
    // serras estilizadas
    ctx.strokeStyle='rgba(107,78,36,.55)'; ctx.lineWidth=2.4;
    for (let i=0;i<130;i++) {
      const x=560+Math.random()*560, y=300+Math.random()*1180, w=16+Math.random()*22;
      ctx.beginPath(); ctx.moveTo(x-w/2,y); ctx.lineTo(x,y-w*0.55); ctx.lineTo(x+w/2,y); ctx.stroke();
    }
    // rios
    ctx.strokeStyle='rgba(90,110,130,.5)'; ctx.lineWidth=3;
    [[41.15,40.9],[40.2,39.9],[38.85,38.7],[37.5,37.3]].forEach(r=>{
      ctx.beginPath(); ctx.moveTo(px(-7.2),py(r[0]));
      ctx.bezierCurveTo(px(-8.0),py(r[0]-0.1),px(-8.5),py(r[1]+0.1),px(-8.85),py(r[1])); ctx.stroke();
    });
    ctx.restore();
    // cidades
    ctx.fillStyle='#5C421F'; ctx.font='34px Georgia';
    [['Porto',-8.62,41.16],['Coimbra',-8.43,40.21],['Lisboa',-9.14,38.72],['Évora',-7.91,38.57],['Faro',-7.93,37.02]].forEach(c=>{
      ctx.beginPath(); ctx.arc(px(c[1]),py(c[2]),6,0,Math.PI*2); ctx.fill();
      ctx.textAlign='left'; ctx.fillText(c[0],px(c[1])+14,py(c[2])+10);
    });
    // oceano + rosa dos ventos
    ctx.save(); ctx.translate(300,1010); ctx.strokeStyle='rgba(92,66,31,.75)'; ctx.fillStyle='rgba(92,66,31,.75)';
    for (let i=0;i<8;i++) {
      ctx.rotate(Math.PI/4);
      ctx.beginPath(); ctx.moveTo(0,0); ctx.lineTo(10,-26); ctx.lineTo(0,-92); ctx.lineTo(-10,-26); ctx.closePath();
      i%2?ctx.stroke():ctx.fill();
    }
    ctx.restore();
    ctx.fillStyle='rgba(92,66,31,.8)'; ctx.textAlign='center';
    ctx.font='italic 34px Georgia'; ctx.fillText('Oceano',300,1160); ctx.fillText('Atlântico',300,1204);
    return {px,py};
  }

  async function buildMapPosterCanvas(groups) {
    const canvas=document.createElement('canvas');
    canvas.width=1200; canvas.height=1600;
    const ctx=canvas.getContext('2d');
    const {px,py}=drawVintageMap(ctx);
    const spots=[{x:70,y:300,r:-0.025},{x:86,y:725,r:0.018},{x:70,y:1150,r:-0.014}];
    for (let i=0;i<groups.length;i++) {
      const group=groups[i], spot=spots[i];
      const pos=memoryPosition(group.latest)||{lat:39.5,lng:-8};
      const inside=pos.lat>36.8&&pos.lat<42.3&&pos.lng>-9.7&&pos.lng<-6.1;
      const mx=inside?px(pos.lng):1128, my=inside?py(pos.lat):spot.y+200;
      ctx.save();
      ctx.translate(spot.x+165,spot.y+200); ctx.rotate(spot.r);
      ctx.shadowColor='rgba(60,35,10,.5)'; ctx.shadowBlur=26; ctx.shadowOffsetY=12;
      ctx.fillStyle='#FFFDF6'; ctx.fillRect(-165,-200,330,400);
      ctx.shadowColor='transparent';
      const blob=photoBlobOf(group.latest);
      if (blob instanceof Blob) {
        try {
          ctx.filter='sepia(0.72) contrast(1.08) brightness(1.03) saturate(0.55)';
          drawCover(ctx,await loadPosterImage(blob),-148,-184,296,296);
          ctx.filter='none';
          ctx.fillStyle='rgba(190,140,70,.14)'; ctx.fillRect(-148,-184,296,296);
        } catch(error) { ctx.filter='none'; ctx.fillStyle='#DCE8D9'; ctx.fillRect(-148,-184,296,296); }
      }
      // fita adesiva
      ctx.fillStyle='rgba(232,214,160,.85)';
      ctx.save(); ctx.translate(0,-200); ctx.rotate(0.04); ctx.fillRect(-58,-16,116,32); ctx.restore();
      ctx.fillStyle='#4A3421'; ctx.textAlign='center';
      ctx.font='italic 46px "Segoe Script","Brush Script MT",cursive';
      ctx.fillText(String(group.place).slice(0,20),0,168);
      ctx.restore();
      // seta curva da polaroid para o lugar
      ctx.strokeStyle='#5C421F'; ctx.fillStyle='#5C421F'; ctx.lineWidth=4;
      const sx=spot.x+338, sy=spot.y+200;
      ctx.beginPath(); ctx.moveTo(sx,sy);
      ctx.quadraticCurveTo((sx+mx)/2, Math.min(sy,my)-70, mx,my); ctx.stroke();
      const ang=Math.atan2(my-(Math.min(sy,my)-70),mx-(sx+mx)/2);
      ctx.beginPath(); ctx.moveTo(mx,my);
      ctx.lineTo(mx-22*Math.cos(ang-0.42),my-22*Math.sin(ang-0.42));
      ctx.lineTo(mx-22*Math.cos(ang+0.42),my-22*Math.sin(ang+0.42));
      ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(mx,my,8,0,Math.PI*2); ctx.fill();
      ctx.strokeStyle='#EFDCB4'; ctx.lineWidth=3; ctx.stroke();
    }
    return canvas;
  }

  async function previewMapPoster() {
    const checked=[...document.querySelectorAll('[data-map-pick]:checked')].map(el=>el.value);
    let places=groupedPlaces().sort((a,b)=>b.items.length-a.items.length);
    if (checked.length) places=places.filter(g=>checked.includes(g.key));
    places=places.slice(0,3);
    if (!places.length) { toast('Escolhe pelo menos um lugar.'); return; }
    toast('A montar a pré-visualização…');
    const canvas=await buildMapPosterCanvas(places);
    let overlay=$('posterPreview');
    if (!overlay) {
      overlay=document.createElement('div'); overlay.id='posterPreview';
      overlay.style.cssText='position:fixed;inset:0;z-index:999;background:rgba(20,14,6,.92);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:18px';
      overlay.innerHTML='<div id="posterPreviewSlot" style="max-height:78vh"></div>'+
        '<div style="display:flex;gap:12px"><button class="primary" id="posterPreviewDownload" type="button">⬇ Descarregar poster</button>'+
        '<button class="primary" id="posterPreviewClose" type="button">Fechar</button></div>';
      document.body.appendChild(overlay);
      overlay.querySelector('#posterPreviewClose').onclick=()=>overlay.remove();
    }
    canvas.style.cssText='max-height:78vh;max-width:92vw;border-radius:6px;box-shadow:0 18px 50px rgba(0,0,0,.6)';
    const slot=overlay.querySelector('#posterPreviewSlot');
    slot.innerHTML=''; slot.appendChild(canvas);
    overlay.querySelector('#posterPreviewDownload').onclick=async()=>{
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if (blob) { downloadBlob(blob,'retalhos-poster-mapa-portugal.png'); toast('Poster descarregado.'); }
    };
  }

  const FINISH_FILTERS=[
    {id:'magia',name:'✨ Magia cinema',css:'contrast(1.18) saturate(1.3) brightness(0.98)',pixel:'drama',vignette:true,grain:true},
    {id:'pintura2',name:'🎨 Pintura',css:'saturate(1.45) contrast(1.12)',pixel:'paint'},
    {id:'desenho',name:'✏️ Desenho',css:'grayscale(1) contrast(1.15)',pixel:'sketch'},
    {id:'seletiva',name:'Cor seletiva',css:'contrast(1.12) brightness(1.02)',pixel:'selective'},
    {id:'pb',name:'Preto e branco forte',css:'grayscale(1) contrast(1.28) brightness(1.03)'},
    {id:'sepia',name:'Sépia dramático',css:'sepia(0.82) contrast(1.22) brightness(0.98) saturate(0.7)',vignette:true,grain:true},
    {id:'cinema',name:'Cinema quente',css:'sepia(0.38) saturate(1.25) contrast(1.14) brightness(0.96)',vignette:true,grain:true},
    {id:'cartaz',name:'Cartaz',css:'saturate(1.7) contrast(1.22) brightness(1.04)',pixel:'posterize'},
    {id:'original',name:'Original',css:'none'}
  ];
  function applyPixelFilter(ctx,x,y,w,h,kind) {
    const img=ctx.getImageData(x,y,w,h), d=img.data;
    for (let i=0;i<d.length;i+=4) {
      const r=d[i],g=d[i+1],b=d[i+2];
      if (kind==='selective') {
        // mantém amarelos/laranjas vivos, o resto vai a preto e branco
        const mx=Math.max(r,g,b), mn=Math.min(r,g,b);
        const yellow = r>110 && g>85 && b<mx*0.62 && (r-b)>55;
        if (!yellow) { const v=0.299*r+0.587*g+0.114*b; d[i]=d[i+1]=d[i+2]=v; }
        else { d[i]=Math.min(255,r*1.12); d[i+1]=Math.min(255,g*1.08); }
      } else if (kind==='drama') {
        // curva dramática + tons divididos: sombras frias, luzes douradas
        const curve=v=>{ const t=v/255; return Math.max(0,Math.min(255,255*(t*t*(3-2*t)*0.55+t*0.45+(t-0.5)*0.22))); };
        let R=curve(r),G=curve(g),B=curve(b);
        const lum=(R+G+B)/765;
        R=Math.min(255,R+lum*lum*34); G=Math.min(255,G+lum*lum*14); B=Math.max(0,B-lum*lum*22);
        R=Math.max(0,R-(1-lum)*(1-lum)*10); B=Math.min(255,B+(1-lum)*(1-lum)*16);
        d[i]=R; d[i+1]=G; d[i+2]=B;
      } else if (kind==='paint') {
        const levels=7;
        d[i]=Math.round(r/255*(levels-1))/(levels-1)*255;
        d[i+1]=Math.round(g/255*(levels-1))/(levels-1)*255;
        d[i+2]=Math.round(b/255*(levels-1))/(levels-1)*255;
      } else if (kind==='sketch') {
        const v=0.299*r+0.587*g+0.114*b;
        const t=Math.max(0,Math.min(255,255-Math.abs(v-128)*1.7));
        d[i]=t*0.98; d[i+1]=t*0.94; d[i+2]=t*0.86;
      } else if (kind==='posterize') {
        const levels=6;
        d[i]=Math.round(r/255*(levels-1))/(levels-1)*255;
        d[i+1]=Math.round(g/255*(levels-1))/(levels-1)*255;
        d[i+2]=Math.round(b/255*(levels-1))/(levels-1)*255;
      }
    }
    ctx.putImageData(img,x,y);
  }
  async function previewFinish(group) {
    const memory=group.latest, blob=photoBlobOf(memory);
    if (!(blob instanceof Blob)) { toast('Esta fotografia não está disponível.'); return; }
    const image=await loadPosterImage(blob);
    let current=FINISH_FILTERS[0]; let intensity=0.75; let compare=1;
    let overlay=$('finishPreview');
    if (overlay) overlay.remove();
    overlay=document.createElement('div'); overlay.id='finishPreview';
    overlay.style.cssText='position:fixed;inset:0;z-index:999;background:rgba(18,16,12,.94);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:16px;overflow:auto';
    overlay.innerHTML='<div id="finishSlot"></div>'+
      '<div id="finishBtns" style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;max-width:94vw"></div>'+
      '<div id="finishIntensity" style="display:flex;gap:8px;align-items:center;color:#EDE4D3;font-size:15px">Intensidade</div>'+
      '<label style="color:#EDE4D3;font-size:15px;display:flex;gap:10px;align-items:center">Antes <input id="finishCompare" type="range" min="0" max="100" value="100" style="width:180px"> Depois</label>'+
      '<div style="display:flex;gap:12px"><button class="primary" id="finishDownload" type="button">⬇ Descarregar</button>'+
      '<button class="primary" id="finishClose" type="button">Fechar</button></div>';
    document.body.appendChild(overlay);
    overlay.querySelector('#finishClose').onclick=()=>overlay.remove();
    const slot=overlay.querySelector('#finishSlot');
    function draw() {
      const W=1080, photoH=Math.round(W*image.naturalHeight/image.naturalWidth);
      const H=Math.min(photoH,1200)+150;
      const canvas=document.createElement('canvas'); canvas.width=W; canvas.height=H;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#FFFDF6'; ctx.fillRect(0,0,W,H);
      drawCover(ctx,image,36,36,W-72,H-186);
      const fx=document.createElement('canvas'); fx.width=W; fx.height=H;
      const fctx=fx.getContext('2d');
      fctx.filter=current.css;
      drawCover(fctx,image,36,36,W-72,H-186);
      fctx.filter='none';
      if (current.pixel) { try { applyPixelFilter(fctx,36,36,W-72,H-186,current.pixel); } catch(e) {} }
      if (current.id==='sepia') { fctx.fillStyle='rgba(190,140,70,.12)'; fctx.fillRect(36,36,W-72,H-186); }
      if (current.vignette) {
        const vg=fctx.createRadialGradient(W/2,(H-150)/2,(H-150)*0.34,W/2,(H-150)/2,(H-150)*0.78);
        vg.addColorStop(0,'rgba(0,0,0,0)'); vg.addColorStop(1,'rgba(20,10,0,.48)');
        fctx.fillStyle=vg; fctx.fillRect(36,36,W-72,H-186);
      }
      if (current.grain) {
        for (let i=0;i<4200;i++) {
          fctx.fillStyle='rgba('+(Math.random()>0.5?'255,240,210':'20,12,4')+','+(Math.random()*0.07)+')';
          fctx.fillRect(36+Math.random()*(W-72),36+Math.random()*(H-186),1.8,1.8);
        }
      }
      ctx.save();
      ctx.beginPath(); ctx.rect(36,36,(W-72)*compare,H-186); ctx.clip();
      ctx.globalAlpha=intensity;
      ctx.drawImage(fx,0,0);
      ctx.restore(); ctx.globalAlpha=1;
      if (compare>0&&compare<1) {
        ctx.strokeStyle='#FFFDF6'; ctx.lineWidth=4;
        ctx.beginPath(); ctx.moveTo(36+(W-72)*compare,36); ctx.lineTo(36+(W-72)*compare,H-150); ctx.stroke();
      }
      const when=captureTime(memory);
      ctx.fillStyle='#3A2E20'; ctx.textAlign='center';
      ctx.font='italic 52px "Segoe Script","Brush Script MT",cursive';
      ctx.fillText(String(group.place).slice(0,34),W/2,H-72);
      ctx.font='32px Georgia'; ctx.fillStyle='#7A6A52';
      ctx.fillText(when?formatDate(when):'',W/2,H-26);
      canvas.style.cssText='max-height:64vh;max-width:92vw;border-radius:4px;box-shadow:0 18px 50px rgba(0,0,0,.6)';
      slot.innerHTML=''; slot.appendChild(canvas);
      return canvas;
    }
    let canvas=draw();
    const btns=overlay.querySelector('#finishBtns');
    FINISH_FILTERS.forEach(f=>{
      const b=document.createElement('button'); b.type='button'; b.className='primary'; b.textContent=f.name;
      b.style.opacity=f.id===current.id?'1':'0.65';
      b.onclick=()=>{ current=f; canvas=draw();
        [...btns.children].forEach((el,i)=>el.style.opacity=FINISH_FILTERS[i].id===current.id?'1':'0.65'); };
      btns.appendChild(b);
    });
    const intBox=overlay.querySelector('#finishIntensity');
    [['Pouco',0.45],['Médio',0.75],['Forte',1]].forEach(([name,val])=>{
      const b=document.createElement('button'); b.type='button'; b.className='primary'; b.textContent=name;
      b.style.opacity=val===intensity?'1':'0.65';
      b.onclick=()=>{ intensity=val; canvas=draw();
        [...intBox.querySelectorAll('button')].forEach((el,i)=>el.style.opacity=[0.45,0.75,1][i]===intensity?'1':'0.65'); };
      intBox.appendChild(b);
    });
    overlay.querySelector('#finishCompare').oninput=event=>{ compare=event.target.value/100; canvas=draw(); };
    overlay.querySelector('#finishDownload').onclick=async()=>{
      const saved=compare; compare=1; canvas=draw(); compare=saved;
      const out=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if (out) { downloadBlob(out,'retalhos-'+current.id+'.png'); toast('Fotografia descarregada.'); }
    };
  }

  function renderShopPanel() {
    const places=groupedPlaces();
    const totalBytes=memories.reduce((sum,memory)=>{
      const blob=photoBlobOf(memory);
      return sum+(blob instanceof Blob?blob.size:0);
    },0);
    $('panelContent').innerHTML=`
      <section class="shop-page">
        <p class="stats-intro">Transforma lugares em posters para guardar ou imprimir e protege o teu arquivo com uma cópia de segurança.</p>
        <article class="shop-card">
          <span class="shop-kicker">POSTERS</span>
          <h3>Poster de um lugar</h3>
          <p>Escolhe um lugar e descarrega um poster PNG com até quatro fotografias, nome, contagem e datas. Sem custos escondidos: o ficheiro é gerado no teu telemóvel.</p>
          <p><strong>${places.length}</strong> ${places.length===1?'lugar disponível':'lugares disponíveis'}</p>
          <button class="primary" id="shopPosters" type="button">Ver lugares e gerar poster</button>
        </article>
        <article class="shop-card">
          <span class="shop-kicker">CÓPIA DE SEGURANÇA</span>
          <h3>Guardar ou restaurar memórias</h3>
          <p>Exporta fotografias, lugares, datas e perfil num ficheiro JSON. Tamanho atual das fotografias: <strong>${formatBytes(totalBytes)}</strong>; a cópia será maior por incluir as imagens codificadas.</p>
          <div class="shop-actions">
            <button class="primary" id="exportBackup" type="button">⬇ Exportar cópia</button>
            <button class="secondary" id="importBackupBtn" type="button">⬆ Importar cópia</button>
          </div>
          <input id="importBackupInput" type="file" accept="application/json,.json" hidden>
          <p class="shop-note">Guarda a cópia fora do telemóvel. Quem tiver esse ficheiro pode ver as fotografias e localizações.</p>
        </article>
        <article class="shop-card">
          <span class="shop-kicker">PRIVACIDADE</span>
          <h3>Onde ficam as tuas memórias?</h3>
          <p>As fotografias ficam guardadas neste dispositivo. Para identificar lugares, coordenadas e pesquisas podem ser enviadas a Photon, Nominatim e GEO API PT. As fotografias não são enviadas para esses serviços.</p>
        </article>
      </section>`;
    $('shopPosters').onclick=()=>showPanel('posters');
    $('exportBackup').onclick=exportBackup;
    $('importBackupBtn').onclick=()=>$('importBackupInput').click();
    $('importBackupInput').onchange=event=>{
      importBackup(event.target.files&&event.target.files[0]);
      event.target.value='';
    };
  }

  function renderPostersPanel() {
    const places = groupedPlaces().sort((a,b) => b.items.length - a.items.length);
    const totalMemories = memories.length;
    const totalPlaces = places.length;

    $('panelContent').innerHTML = `
      <section class="posters-page">
        <p class="stats-intro">
          Transforma as tuas viagens e lugares em posters de memória com estética vintage e editorial.
        </p>
        <div class="posters-highlight">
          <div>
            <strong>${totalPlaces}</strong>
            <span>${totalPlaces === 1 ? 'Local disponível' : 'Locais disponíveis'}</span>
          </div>
          <div>
            <strong>${totalMemories}</strong>
            <span>${totalMemories === 1 ? 'Memória no arquivo' : 'Memórias no arquivo'}</span>
          </div>
        </div>
        ${
          places.length
            ? `<div class="posters-grid">
                ${places.map(group => `
                  <article class="poster-card" data-poster-key="${escapeHtml(group.key)}">
                    <div class="poster-frame">
                      <span class="poster-tag">RETALHOS · POSTER</span>
                      <h4>${escapeHtml(group.place)}</h4>
                      <small>${group.items.length} ${group.items.length === 1 ? 'fotografia' : 'fotografias'}</small>
                    </div>
                    <button class="primary" type="button" data-finish="${escapeHtml(group.key)}">🎨 Acabamento com filtro</button><button class="primary poster-download" type="button" data-poster-download="${escapeHtml(group.key)}">⬇ Descarregar poster PNG</button>
                  </article>
                `).join('')}
              </div>`
            : `<div class="empty-gallery">Ainda não há locais com fotografias para gerar posters.</div>`
        }
      </section>
    `;

    if (!$('retalhos-posters-style')) {
      const s = document.createElement('style');
      s.id = 'retalhos-posters-style';
      s.textContent = `
        .posters-highlight {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 10px;
          margin: 12px 0 16px;
        }
        .posters-highlight > div {
          background: var(--paper, #FFFDF9);
          border: 1px solid var(--line, #CBD8C9);
          border-radius: 14px;
          padding: 12px;
          text-align: center;
        }
        .posters-highlight strong {
          display: block;
          font-size: 20px;
          color: var(--green, #234233);
        }
        .posters-highlight span {
          font-size: 12px;
          color: var(--muted, #6C7D6F);
        }
        .posters-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 12px;
        }
        .poster-card {
          background: #F3EAD8;
          border: 1px solid #D8C7A8;
          border-radius: 14px;
          padding: 12px;
          cursor: pointer;
          box-shadow: 0 4px 14px rgba(35, 66, 51, 0.08);
        }
        .poster-frame {
          border: 1px solid #C96D54;
          border-radius: 10px;
          padding: 12px 10px;
          min-height: 120px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          background: #FFFDF9;
        }
        .poster-tag {
          font-size: 9px;
          letter-spacing: 1.2px;
          color: #C96D54;
          font-weight: bold;
        }
        .poster-frame h4 {
          margin: 8px 0 4px;
          font-family: Georgia, serif;
          font-size: 15px;
          font-weight: normal;
          color: #234233;
        }
        .poster-frame small {
          font-size: 11px;
          color: #6C7D6F;
        }
      `;
      document.head.appendChild(s);
    }

    $('panelContent').querySelectorAll('[data-poster-key]').forEach(card => {
      card.onclick = () => showPlaceGallery(card.dataset.posterKey);
    });
    $('panelContent').querySelectorAll('[data-finish]').forEach(button => {
      button.onclick = event => {
        event.stopPropagation();
        const group=places.find(item=>item.key===button.dataset.finish);
        if(group) previewFinish(group);
      };
    });
    $('panelContent').querySelectorAll('[data-poster-download]').forEach(button => {
      button.onclick = event => {
        event.stopPropagation();
        const group=places.find(item=>item.key===button.dataset.posterDownload);
        if(group) downloadPoster(group);
      };
    });
  }

  function showPanel(tab) {
    placeSelectionMode=false;
    $('map-wrap').style.display='none';
    $('panel').classList.add('open');

    const titles={
      memories:'As minhas memórias',
      explore:'Explorar',
      maps:'Posters',
      posters:'Posters',
      profile:'O meu perfil',
      shop:'Loja e cópias de segurança'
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

    } else if(tab==='profile') {

      renderProfilePanel();

    } else if(tab==='maps' || tab==='posters') {

      renderPostersPanel();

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
    placeSelectionMode=false;
    $('panel').classList.remove('open');
    $('map-wrap').style.display='block';
    document.querySelectorAll('.nav-item').forEach(button=>button.classList.remove('active'));
    document.querySelector('[data-tab="map"]').classList.add('active');
    setTimeout(()=>map.invalidateSize(),100);
  }

  $('closePanel').onclick=returnToMap;

  const mapsNavBtn = document.querySelector('.nav-item[data-tab="maps"]');
  if (mapsNavBtn) {
    mapsNavBtn.dataset.tab = 'posters';
    const labelSpan = mapsNavBtn.querySelector('span:last-child, small, .nav-label');
    if (labelSpan) labelSpan.textContent = 'Posters';
  }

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
