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

  // === ESTÚDIO DE PÓSTERES — SECÇÃO MAPAS (V1) ===
  // Ponto único para substituir a arte final de cada mapa quando estiver pronta
  const POSTER_TEMPLATES_V1 = [
    {
      id: 'portugal',
      title: 'PORTUGAL',
      // Troca este URL/caminho pela imagem final do póster de Portugal quando quiseres
      artworkUrl: '',
      slots: [
        { id: 0, hint: 'Foto 1 (Norte / Porto)', target: { xPct: 56, yPct: 28 } },
        { id: 1, hint: 'Foto 2 (Centro / Lisboa)', target: { xPct: 52, yPct: 62 } },
        { id: 2, hint: 'Foto 3 (Sul / Algarve)', target: { xPct: 55, yPct: 86 } }
      ]
    }
  ];

  const posterStudioState = {
    selectedTemplateId: 'portugal',
    activeSlotIndex: 0,
    photosByTemplate: {
      portugal: [null, null, null]
    },
    selectedFinish: 'Papel Algodão Fine Art (300g)'
  };

  function applySepiaToDataUrl(dataUrl, callback) {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const maxDim = 1200;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');

      // Conversão para sépia envelhecido (sem alterar o ficheiro original)
      ctx.filter = 'sepia(0.88) contrast(1.06) brightness(0.88) saturate(0.75)';
      ctx.drawImage(img, 0, 0, width, height);

      // Véu quente de papel antigo por cima
      ctx.filter = 'none';
      ctx.fillStyle = 'rgba(138, 92, 42, 0.14)';
      ctx.fillRect(0, 0, width, height);

      callback(canvas.toDataURL('image/jpeg', 0.88));
    };
    img.src = dataUrl;
  }

  function renderPosterStudioV1(container) {
    if (!container) return;

    const tpl =
      POSTER_TEMPLATES_V1.find((t) => t.id === posterStudioState.selectedTemplateId) ||
      POSTER_TEMPLATES_V1[0];
    const currentPhotos = posterStudioState.photosByTemplate[tpl.id] || [null, null, null];

    container.innerHTML = `
      <div class="retalhos-poster-studio">
        <div class="retalhos-poster-picker" id="posterTemplatePicker">
          ${POSTER_TEMPLATES_V1.map(
            (item) => `
            <button type="button"
              class="retalhos-poster-chip ${item.id === tpl.id ? 'is-active' : ''}"
              data-tpl="${item.id}">
              ${escapeHtml(item.title)}
            </button>`
          ).join('')}
        </div>

        <div class="retalhos-poster-sheet" id="posterSheet"
             style="${tpl.artworkUrl ? `background-image: url('${escapeHtml(tpl.artworkUrl)}')` : ''}">
          <div class="retalhos-poster-title-bar">${escapeHtml(tpl.title)}</div>

          <svg class="retalhos-poster-pointers" viewBox="0 0 100 100" preserveAspectRatio="none">
            ${tpl.slots
              .map((slot, idx) => {
                const startX = 40;
                const startY = 18 + idx * 31;
                return `<line x1="${startX}" y1="${startY}" x2="${slot.target.xPct}" y2="${slot.target.yPct}"
                          stroke="#f6ebd6" stroke-width="0.65" stroke-dasharray="1.4,1" />
                        <circle cx="${slot.target.xPct}" cy="${slot.target.yPct}" r="1.2" fill="#f6ebd6" />`;
              })
              .join('')}
          </svg>

          <div class="retalhos-poster-body">
            <div class="retalhos-poster-left-slots">
              ${tpl.slots
                .map((slot, idx) => {
                  const photo = currentPhotos[idx];
                  return `
                    <div class="retalhos-poster-slot" data-slot="${idx}">
                      ${
                        photo
                          ? `<img src="${photo.sepiaDataUrl}" alt="${escapeHtml(slot.hint)}" />
                             <span class="retalhos-poster-slot-label">${escapeHtml(photo.caption || slot.hint)}</span>`
                          : `<span class="retalhos-poster-slot-placeholder">${escapeHtml(slot.hint)}<br/>Toca para escolher</span>`
                      }
                    </div>`;
                })
                .join('')}
            </div>
            <div class="retalhos-poster-map-zone" aria-hidden="true"></div>
          </div>
        </div>

        <input type="file" id="posterFileInput" accept="image/*" style="display:none" />

        <div class="retalhos-poster-actions">
          <button type="button" class="retalhos-poster-btn" id="posterChoosePhotoBtn">
            Escolher foto atual (→ sépia)
          </button>
          <button type="button" class="retalhos-poster-btn is-secondary" id="posterSendStoreBtn">
            Preparar para a Loja
          </button>
        </div>

        <div id="posterStoreSummary" style="font-size:0.84rem;color:#4a3525;"></div>
      </div>
    `;

    const fileInput = container.querySelector('#posterFileInput');

    container.querySelectorAll('.retalhos-poster-chip').forEach((chipEl) => {
      chipEl.addEventListener('click', () => {
        posterStudioState.selectedTemplateId = chipEl.dataset.tpl;
        renderPosterStudioV1(container);
      });
    });

    container.querySelectorAll('.retalhos-poster-slot').forEach((slotEl) => {
      slotEl.addEventListener('click', () => {
        posterStudioState.activeSlotIndex = Number(slotEl.dataset.slot);
        fileInput.click();
      });
    });

    container.querySelector('#posterChoosePhotoBtn')?.addEventListener('click', () => {
      fileInput.click();
    });

    fileInput?.addEventListener('change', (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        applySepiaToDataUrl(reader.result, (sepiaDataUrl) => {
          const slotIdx = posterStudioState.activeSlotIndex;
          posterStudioState.photosByTemplate[tpl.id][slotIdx] = {
            caption: file.name.replace(/\.[^.]+$/, ''),
            sepiaDataUrl
          };
          renderPosterStudioV1(container);
        });
      };
      reader.readAsDataURL(file);
    });

    container.querySelector('#posterSendStoreBtn')?.addEventListener('click', () => {
      const filledCount = (posterStudioState.photosByTemplate[tpl.id] || []).filter(Boolean).length;
      const summaryEl = container.querySelector('#posterStoreSummary');
      if (summaryEl) {
        summaryEl.innerHTML = `<strong>Pronto para a Loja:</strong> Póster <em>${escapeHtml(tpl.title)}</em> com <strong>${filledCount}/3</strong> fotos tratadas em sépia — Acabamento: <em>${escapeHtml(posterStudioState.selectedFinish)}</em>.`;
      }
    });
  }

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
    const originalDate=exifDateToTimestamp(metadata.
