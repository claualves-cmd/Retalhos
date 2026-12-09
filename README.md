# Retalhos

*O mundo feito de memórias.*

Aplicação web para guardar fotografias por lugar, explorar o território das tuas memórias e gerar posters PNG por lugar.

## Funcionalidades

- Importar fotografias da galeria ou da câmara.
- Aproveitar data e coordenadas GPS EXIF quando existirem.
- Organizar memórias por lugar e tratar fotografias sem localização.
- Explorar países, regiões, distritos, concelhos e anos.
- Gerar e descarregar posters PNG por lugar.
- Exportar e importar cópias de segurança JSON com fotografias, metadados e perfil.
- Funcionar como PWA, com o esqueleto da aplicação disponível offline depois da primeira visita.

## Privacidade e dados

As fotografias e memórias ficam guardadas localmente no dispositivo, em IndexedDB; o perfil fica em `localStorage`. Para identificar lugares, coordenadas e pesquisas podem ser enviadas a Photon, Nominatim e GEO API PT. As fotografias não são enviadas para esses serviços.

Uma cópia de segurança exportada inclui fotografias e localizações. Guarda-a num sítio seguro.

## Ficheiros

- `index.html` — estrutura da aplicação.
- `app.js` — lógica das memórias, mapa, exploração, posters e cópias de segurança.
- `estilos.css` — identidade visual e layout.
- `manifest.webmanifest` e `icon.svg` — instalação como PWA.
- `service-worker.js` — cache offline versionada do esqueleto da aplicação.
