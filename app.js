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
        $('assignPlace').value = 'Local escolhido no mapa';$('assignPlace').dataset.mapName = '1';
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

    window.addEventListener('
