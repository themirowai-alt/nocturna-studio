# Nocturna Studio · Fase 3

DAW local y libre orientada a la música urbana (reguetón oscuro, perreo futurista, reguetón melódico).
Esta fase genera un beat original, lo reproduce, cambia el BPM y lo exporta a WAV. El audio es real y se sintetiza en un motor C++. No hay loops ni samples de terceros.

## Ejecutar

Necesitas `g++` (C++17) y Node 18 o superior. No hay dependencias que instalar.

```bash
./start.sh          # compila el motor si falta y abre http://127.0.0.1:5230
npm test            # prueba funcional: genera, renderiza a 94 y 120 BPM y verifica el WAV
```

## Arquitectura

```
UI (navegador, app/ui)  ──HTTP local──▶  servidor Node (app/server.js)
                                           │  generador de beats (app/generator.js) → proyecto JSON editable
                                           ▼
                                motor C++ (engine/src) → WAV 24 bits/48 kHz + medidas
```

- **Proyecto = JSON**: pistas, notas (posición en semicorcheas, tono, duración, velocidad), mezcla y secciones. Como las notas se guardan en pasos y no en segundos, un cambio de BPM vuelve a renderizar el mismo beat. El proyecto se guarda junto a cada WAV exportado.
- **Motor** (`engine/src/main.cpp`, `dsp.hpp`): síntesis de bombo, caja, rim, hats, 808 con saturación, pad de sierras con antialiasing polyBLEP y pluck con filtro de estado variable. Incluye sidechain disparado por el bombo, envíos a reverb (tipo Freeverb) y delay ping-pong sincronizado, y un limitador con anticipación a -1 dBFS. Devuelve el pico, el RMS, la reducción del limitador y los recortes medidos.
- **Generador**: algorítmico y determinista (la misma semilla da el mismo beat). Arma el dembow, progresiones menores, un 808 que sigue la fundamental y un motivo melódico que varía en el coro. Estructura: Intro, Verso, Pre, Coro, Verso, Coro y Outro.
- **IA (fase 5)**: el asistente no tocará el audio directamente. Emitirá comandos estructurados (`set_bpm`, `replace_pattern {track, section}` y similares) que se validan contra el esquema del proyecto antes de aplicarse, de modo que cada cambio se puede comprobar y deshacer. El generador de esta fase ya es una de esas acciones.

### Por qué esta tecnología
- **C++** para el DSP: baja latencia y el camino natural hacia JUCE (GPLv3 o licencia comercial; si el proyecto es GPL, es gratis) para audio en tiempo real, VST3 y MIDI en las fases 3 y 4.
- **Node + UI web** para iterar rápido en la interfaz. Se puede empaquetar después con Electron o Tauri.
- Rust con `cpal` y `nih-plug` es una alternativa válida. Descartado por ahora porque no hay toolchain de Rust instalado.

## Uso

- **Channel Rack**: secuenciador por pasos (16, 32 o 64 pasos). Cada canal tiene silencio, solo y volumen. Clic en el nombre abre el **instrumento**: sus parámetros de síntesis, un botón para escucharlo y su mezcla rápida. «Añadir canal» crea otro instrumento.
- **Piano Roll**: clic para crear una nota (suena al crearla), arrastrar para moverla, arrastrar el borde para la duración, clic derecho para borrar y Mayús + rueda para la velocidad. Clic en el teclado de la izquierda escucha la nota.
- **Playlist**: los clips se colocan, se mueven y se quitan. «Automatizar» añade un carril para el parámetro elegido: clic añade un punto, arrastrar lo mueve y clic derecho lo borra. La automatización solo se aplica en modo Canción.
- **Mezclador**: una tira por canal con panorama, fader, silencio, solo, pico y reducción del compresor del último render. Al seleccionar una tira aparecen sus inserts: saturación, paso alto, paso bajo, EQ de 3 bandas, compresor y envíos a reverb y delay, más el sidechain del bombo. La tira Master lleva EQ, compresor de bus, limitador y los ajustes de la reverb y el delay.
- Doble clic en cualquier control lo devuelve a su valor por defecto. Atajos: Espacio, Ctrl+Z, Ctrl+Shift+Z o Ctrl+Y, Ctrl+S y Esc (cierra el panel).

### Instrumentos (todos sintetizados en el motor, sin samples)
Bombo, Caja, Palmas, Rim, Hi-hat, Hat abierto, Bajo 808 (monofónico, con saturación y glide), Pad (3 sierras desafinadas), Pluck (filtro con envolvente) y Campana FM.
Sus parámetros están definidos en `app/ui/schema.js`, que comparten la interfaz y el validador del servidor.

### Cadena de un canal en el motor
notas sintetizadas, saturación, paso alto, EQ (estante de 120 Hz, campana, estante de 8 kHz), paso bajo, compresor, volumen con sidechain, panorama y envíos.
Master: EQ, compresor de bus, ganancia y limitador con anticipación. Los parámetros automatizables (volumen, panorama, paso bajo, paso alto, envíos y ganancia del master) se evalúan cada 32 muestras.

Modelo de proyecto v3: `channels` (instrumento + `params` + tira de mezcla), `patterns`, `playlist`, `master`, `fx` y `automation`. Cualquier valor fuera de rango se rechaza con un mensaje que dice qué falla. Los proyectos v1 y v2 se convierten solos al abrirlos.

## Estado

| Hecho | Falta |
|---|---|
| Fase 1: generar, escuchar, cambiar BPM, exportar WAV 24 bits | |
| Fase 2: Channel Rack, Piano Roll, Playlist, patrones, deshacer, guardar | Selección múltiple y copiar en el Piano Roll, recortar clips |
| Fase 3: 10 instrumentos con parámetros, añadir y borrar canales | Plugins VST3 (necesitan un host nativo, ver abajo) |
| Mezclador: EQ, compresor, saturación, filtros, envíos, solo | Medidores en tiempo real (ahora muestran el pico del último render) |
| Automatización de 6 parámetros por canal y de la ganancia del master | Automatizar parámetros de instrumento y curvas que no sean lineales |
| Escucha de notas al dibujar (render real del motor) | Control MIDI |
| Pruebas que miden el audio: EQ, fader exacto en dB, compresor, automatización | Voz (fase 4), IA (fase 5), MP3, stems, LUFS y true peak (fase 6) |

**Sobre el tiempo real:** sigue sin haberlo. Cada cambio se renderiza en el motor (un patrón tarda menos de medio segundo, la canción entera unos 2 segundos y una nota suelta unos 50 ms) y luego suena. Para reproducir en tiempo real, para VST3 y para MIDI hace falta un host de audio nativo: JUCE con CMake, o ALSA o JACK con sus cabeceras de desarrollo. Otra vía es compilar el motor a WebAssembly con Emscripten. Ninguna de esas herramientas está instalada en este equipo y no hay `sudo` para instalarlas. Con `sudo apt install cmake libasound2-dev` se podría empezar.
En pantallas de menos de 900 px se oculta la lista de patrones: la aplicación está pensada para escritorio.
