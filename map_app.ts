/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * This file defines the main `gdm-map-app` LitElement component.
 * This component is responsible for:
 * - Rendering the user interface, including the Google Photorealistic 3D Map,
 *   chat messages area, and user input field.
 * - Managing the state of the chat (e.g., idle, generating, thinking).
 * - Handling user input and sending messages to the Gemini AI model.
 * - Processing responses from the AI, including displaying text and handling
 *   function calls (tool usage) related to map interactions.
 * - Integrating with the Google Maps JavaScript API to load and control the map,
 *   display markers, polylines for routes, and geocode locations.
 * - Providing the `handleMapQuery` method, which is called by the MCP server
 *   (via index.tsx) to update the map based on AI tool invocations.
 */

// Google Maps JS API Loader: Used to load the Google Maps JavaScript API.
import {Loader} from '@googlemaps/js-api-loader';
import hljs from 'highlight.js';
import {html, LitElement, PropertyValueMap} from 'lit';
import {customElement, query, state} from 'lit/decorators.js';
import {classMap} from 'lit/directives/class-map.js';
import {Marked} from 'marked';
import {markedHighlight} from 'marked-highlight';

import {MapParams} from './mcp_maps_server';

/** Markdown formatting function with syntax hilighting */
export const marked = new Marked(
  markedHighlight({
    async: true,
    emptyLangClass: 'hljs',
    langPrefix: 'hljs language-',
    highlight(code, lang, info) {
      const language = hljs.getLanguage(lang) ? lang : 'plaintext';
      return hljs.highlight(code, {language}).value;
    },
  }),
);

const ICON_BUSY = html`<svg
  class="rotating"
  xmlns="http://www.w3.org/2000/svg"
  height="24px"
  viewBox="0 -960 960 960"
  width="24px"
  fill="currentColor">
  <path
    d="M480-80q-82 0-155-31.5t-127.5-86Q143-252 111.5-325T80-480q0-83 31.5-155.5t86-127Q252-817 325-848.5T480-880q17 0 28.5 11.5T520-840q0 17-11.5 28.5T480-800q-133 0-226.5 93.5T160-480q0 133 93.5 226.5T480-160q133 0 226.5-93.5T800-480q0-17 11.5-28.5T840-520q17 0 28.5 11.5T880-480q0 82-31.5 155t-86 127.5q-54.5 54.5-127 86T480-80Z" />
</svg>`;

/**
 * Chat state enum to manage the current state of the chat interface.
 */
export enum ChatState {
  IDLE,
  GENERATING,
  THINKING,
  EXECUTING,
}

/**
 * Chat tab enum to manage the current selected tab in the chat interface.
 */
enum ChatTab {
  GEMINI,
}

/**
 * Chat role enum to manage the current role of the message.
 */
export enum ChatRole {
  USER,
  ASSISTANT,
  SYSTEM,
}

// Google Maps API Key: Replace with your actual Google Maps API key.
// This key is essential for loading and using Google Maps services.
// Ensure this key is configured with access to the "Maps JavaScript API",
// "Geocoding API", and the "Directions API".
const USER_PROVIDED_GOOGLE_MAPS_API_KEY: string =
  'AIzaSyAJPTwj4S8isr4b-3NtqVSxk450IAS1lOQ'; // <-- REPLACE THIS WITH YOUR ACTUAL API KEY

const EXAMPLE_PROMPTS = [
  'Show me directions from Tokyo Tower to Shibuya Crossing.',
  'Can you show me a beautiful beach?',
  'Show me San Francisco',
  'Give me directions from the Eiffel Tower to the Louvre Museum.',
  'Where is a place with a tilted tower?',
  'Can you show me Diamond Head in Hawaii?',
  "Let's go to Venice, Italy.",
  'Take me to the northernmost capital city in the world',
  "What's the way from Buckingham Palace to the Tower of London?",
  "How about the southernmost permanently inhabited settlement? What's it called and where is it?",
  "Let's jump to Machu Picchu in Peru",
  'Can you show me the Three Gorges Dam in China?',
  'Can you find a town or city with an unusual name and show it to me?',
  'How do I get from Times Square, New York to Central Park?',
  'Show me the route from the Golden Gate Bridge to Alcatraz Island.',
];

/**
 * MapApp component for Photorealistic 3D Maps.
 */
@customElement('gdm-map-app')
export class MapApp extends LitElement {
  @query('#anchor') anchor?: HTMLDivElement;
  @query('#mapContainer') mapContainerElement3D?: HTMLElement;
  @query('#mapContainer2D') mapContainerElement2D?: HTMLElement;
  @query('#messageInput') messageInputElement?: HTMLInputElement;

  @state() chatState = ChatState.IDLE;
  @state() isRunning = true;
  @state() selectedChatTab = ChatTab.GEMINI;
  @state() inputMessage = '';
  @state() messages: HTMLElement[] = [];
  @state() mapInitialized = false;
  @state() mapError = '';

  @state() private is3DView = true;
  @state() private showTrafficLayer = false;
  @state() private showTransitLayer = false;
  @state() private showBicyclingLayer = false;

  private map3D?: any;
  private map2D?: any;

  private geocoder?: any;
  private directionsService?: any;

  // FIX: Declare the missing Map3DElement property.
  private Map3DElement?: any;
  private Marker3DElement?: any;
  private Polyline3DElement?: any;

  private marker3D?: any;
  private originMarker3D?: any;
  private destinationMarker3D?: any;
  private routePolyline3D?: any;

  private marker2D?: any;
  private directionsRenderer?: any;

  private trafficLayer?: any;
  private transitLayer?: any;
  private bicyclingLayer?: any;

  sendMessageHandler?: CallableFunction;

  constructor() {
    super();
    this.setNewRandomPrompt();
  }

  createRenderRoot() {
    return this;
  }

  protected firstUpdated(
    _changedProperties: PropertyValueMap<any> | Map<PropertyKey, unknown>,
  ): void {
    this.loadMap();
  }

  protected updated(
    changedProperties: PropertyValueMap<any> | Map<PropertyKey, unknown>,
  ) {
    if (changedProperties.has('is3DView') && !this.is3DView && !this.map2D) {
      this.initializeMap2D();
    }
  }

  private setNewRandomPrompt() {
    if (EXAMPLE_PROMPTS.length > 0) {
      this.inputMessage =
        EXAMPLE_PROMPTS[Math.floor(Math.random() * EXAMPLE_PROMPTS.length)];
    }
  }

  async loadMap() {
    const isApiKeyPlaceholder =
      USER_PROVIDED_GOOGLE_MAPS_API_KEY ===
        'YOUR_ACTUAL_GOOGLE_MAPS_API_KEY_REPLACE_ME' ||
      USER_PROVIDED_GOOGLE_MAPS_API_KEY === '';

    if (isApiKeyPlaceholder) {
      this.mapError = `Google Maps API Key is not configured correctly.
Please edit the map_app.ts file and replace the placeholder value for
USER_PROVIDED_GOOGLE_MAPS_API_KEY with your actual API key.
You can find this constant near the top of the map_app.ts file.`;
      console.error(this.mapError);
      this.requestUpdate();
      return;
    }

    const loader = new Loader({
      apiKey: USER_PROVIDED_GOOGLE_MAPS_API_KEY,
      version: 'beta',
      libraries: ['maps', 'geocoding', 'routes', 'geometry'],
    });

    try {
      const google = await loader.load();
      const maps3dLibrary = await google.maps.importLibrary('maps3d');
      this.Map3DElement = maps3dLibrary.Map3DElement;
      this.Marker3DElement = maps3dLibrary.Marker3DElement;
      this.Polyline3DElement = maps3dLibrary.Polyline3DElement;
      this.directionsService = new google.maps.DirectionsService();

      this.trafficLayer = new google.maps.TrafficLayer();
      this.transitLayer = new google.maps.TransitLayer();
      this.bicyclingLayer = new google.maps.BicyclingLayer();

      this.initializeMap3D();
      this.mapInitialized = true;
      this.mapError = '';
    } catch (error) {
      console.error('Error loading Google Maps API:', error);
      this.mapError =
        'Could not load Google Maps. Check console for details and ensure API key is correct. If using 3D features, ensure any necessary Map ID is correctly configured if required programmatically.';
      this.mapInitialized = false;
    }
    this.requestUpdate();
  }

  initializeMap3D() {
    if (!this.mapContainerElement3D || !this.Map3DElement) return;
    this.map3D = this.mapContainerElement3D;
    if (!this.geocoder) {
      this.geocoder = new (window as any).google.maps.Geocoder();
    }
  }

  initializeMap2D() {
    if (!this.mapContainerElement2D) return;
    const center = {lat: 0, lng: 0};
    let zoom = 2;

    if (this.map3D) {
      const camera = (this.map3D as any).camera;
      center.lat = camera.center.lat;
      center.lng = camera.center.lng;
      zoom = 12;
    }

    this.map2D = new (window as any).google.maps.Map(
      this.mapContainerElement2D,
      {
        center,
        zoom,
        mapId: '2d-map',
        mapTypeControl: false,
      },
    );
    this.directionsRenderer = new (
      window as any
    ).google.maps.DirectionsRenderer();
    this.directionsRenderer.setMap(this.map2D);
    this.updateAllLayers();
  }

  setChatState(state: ChatState) {
    this.chatState = state;
  }

  private _clearMapElements() {
    if (this.marker3D) {
      this.marker3D.remove();
      this.marker3D = undefined;
    }
    if (this.routePolyline3D) {
      this.routePolyline3D.remove();
      this.routePolyline3D = undefined;
    }
    if (this.originMarker3D) {
      this.originMarker3D.remove();
      this.originMarker3D = undefined;
    }
    if (this.destinationMarker3D) {
      this.destinationMarker3D.remove();
      this.destinationMarker3D = undefined;
    }

    if (this.marker2D) {
      this.marker2D.setMap(null);
      this.marker2D = undefined;
    }
    if (this.directionsRenderer) {
      this.directionsRenderer.setDirections({routes: []});
    }
  }

  private async _handleViewLocation(locationQuery: string) {
    if (!this.mapInitialized || !this.geocoder) {
      if (!this.mapError) {
        const {textElement} = this.addMessage('error', 'Processing error...');
        textElement.innerHTML = await marked.parse(
          'Map is not ready to display locations. Please check configuration.',
        );
      }
      return;
    }
    this._clearMapElements();

    this.geocoder.geocode(
      {address: locationQuery},
      async (results: any, status: string) => {
        if (status === 'OK' && results && results[0]) {
          const location = results[0].geometry.location;
          if (this.is3DView && this.map3D && this.Marker3DElement) {
            const cameraOptions = {
              center: {lat: location.lat(), lng: location.lng(), altitude: 0},
              heading: 0,
              tilt: 67.5,
              range: 2000,
            };
            (this.map3D as any).flyCameraTo({
              endCamera: cameraOptions,
              durationMillis: 1500,
            });

            this.marker3D = new this.Marker3DElement();
            this.marker3D.position = {
              lat: location.lat(),
              lng: location.lng(),
              altitude: 0,
            };
            this.marker3D.label =
              locationQuery.length > 30
                ? locationQuery.substring(0, 27) + '...'
                : locationQuery;
            (this.map3D as any).appendChild(this.marker3D);
          } else if (!this.is3DView && this.map2D) {
            this.map2D.setCenter(location);
            this.map2D.setZoom(15);
            this.marker2D = new (window as any).google.maps.Marker({
              position: location,
              map: this.map2D,
              title: locationQuery,
            });
          }
        } else {
          console.error(
            `Geocode was not successful for "${locationQuery}". Reason: ${status}`,
          );
          const rawErrorMessage = `Could not find location: ${locationQuery}. Reason: ${status}`;
          const {textElement} = this.addMessage('error', 'Processing error...');
          textElement.innerHTML = await marked.parse(rawErrorMessage);
        }
      },
    );
  }

  private async _handleDirections(
    originQuery: string,
    destinationQuery: string,
  ) {
    if (!this.mapInitialized || !this.directionsService) {
      if (!this.mapError) {
        const {textElement} = this.addMessage('error', 'Processing error...');
        textElement.innerHTML = await marked.parse(
          'Map is not ready for directions. Please check configuration.',
        );
      }
      return;
    }
    this._clearMapElements();

    this.directionsService.route(
      {
        origin: originQuery,
        destination: destinationQuery,
        travelMode: (window as any).google.maps.TravelMode.DRIVING,
      },
      async (response: any, status: string) => {
        if (status === 'OK' && response?.routes?.length > 0) {
          if (this.is3DView) {
            this._handleDirections3D(response);
          } else {
            this._handleDirections2D(response);
          }
        } else {
          console.error(
            `Directions request failed. Origin: "${originQuery}", Destination: "${destinationQuery}". Status: ${status}. Response:`,
            response,
          );
          const rawErrorMessage = `Could not get directions from "${originQuery}" to "${destinationQuery}". Reason: ${status}`;
          const {textElement} = this.addMessage('error', 'Processing error...');
          textElement.innerHTML = await marked.parse(rawErrorMessage);
        }
      },
    );
  }

  private _handleDirections2D(response: any) {
    if (!this.map2D || !this.directionsRenderer) return;
    this.directionsRenderer.setDirections(response);
  }

  private _handleDirections3D(response: any) {
    if (!this.map3D || !this.Marker3DElement || !this.Polyline3DElement) return;

    const route = response.routes[0];

    if (route.overview_path) {
      const pathCoordinates = route.overview_path.map((p: any) => ({
        lat: p.lat(),
        lng: p.lng(),
        altitude: 5,
      }));
      this.routePolyline3D = new this.Polyline3DElement();
      this.routePolyline3D.coordinates = pathCoordinates;
      this.routePolyline3D.strokeColor = 'blue';
      this.routePolyline3D.strokeWidth = 10;
      (this.map3D as any).appendChild(this.routePolyline3D);
    }

    if (route.legs?.[0]?.start_location) {
      const originLocation = route.legs[0].start_location;
      this.originMarker3D = new this.Marker3DElement();
      this.originMarker3D.position = {
        lat: originLocation.lat(),
        lng: originLocation.lng(),
        altitude: 0,
      };
      this.originMarker3D.label = 'Origin';
      this.originMarker3D.style = {color: {r: 0, g: 128, b: 0, a: 1}};
      (this.map3D as any).appendChild(this.originMarker3D);
    }

    if (route.legs?.[0]?.end_location) {
      const destinationLocation = route.legs[0].end_location;
      this.destinationMarker3D = new this.Marker3DElement();
      this.destinationMarker3D.position = {
        lat: destinationLocation.lat(),
        lng: destinationLocation.lng(),
        altitude: 0,
      };
      this.destinationMarker3D.label = 'Destination';
      this.destinationMarker3D.style = {color: {r: 255, g: 0, b: 0, a: 1}};
      (this.map3D as any).appendChild(this.destinationMarker3D);
    }

    if (route.bounds) {
      const bounds = route.bounds;
      const center = bounds.getCenter();
      let range = 10000;
      if ((window as any).google.maps.geometry?.spherical) {
        const spherical = (window as any).google.maps.geometry.spherical;
        const ne = bounds.getNorthEast();
        const sw = bounds.getSouthWest();
        const diagonalDistance = spherical.computeDistanceBetween(ne, sw);
        range = diagonalDistance * 1.7;
      }
      range = Math.max(range, 2000);

      const cameraOptions = {
        center: {lat: center.lat(), lng: center.lng(), altitude: 0},
        heading: 0,
        tilt: 45,
        range: range,
      };
      (this.map3D as any).flyCameraTo({
        endCamera: cameraOptions,
        durationMillis: 2000,
      });
    }
  }

  async handleMapQuery(params: MapParams) {
    if (params.location) {
      this._handleViewLocation(params.location);
    } else if (params.origin && params.destination) {
      this._handleDirections(params.origin, params.destination);
    } else if (params.destination) {
      this._handleViewLocation(params.destination);
    }
  }

  setInputField(message: string) {
    this.inputMessage = message.trim();
  }

  addMessage(role: string, message: string) {
    const div = document.createElement('div');
    div.classList.add('turn');
    div.classList.add(`role-${role.trim()}`);
    div.setAttribute('aria-live', 'polite');

    const thinkingDetails = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Thinking process';
    thinkingDetails.classList.add('thinking');
    thinkingDetails.setAttribute('aria-label', 'Model thinking process');
    const thinkingElement = document.createElement('div');
    thinkingDetails.append(summary);
    thinkingDetails.append(thinkingElement);
    div.append(thinkingDetails);

    const textElement = document.createElement('div');
    textElement.className = 'text';
    textElement.innerHTML = message;
    div.append(textElement);

    this.messages = [...this.messages, div];
    this.scrollToTheEnd();
    return {
      thinkingContainer: thinkingDetails,
      thinkingElement: thinkingElement,
      textElement: textElement,
    };
  }

  scrollToTheEnd() {
    if (!this.anchor) return;
    this.anchor.scrollIntoView({
      behavior: 'smooth',
      block: 'end',
    });
  }

  async sendMessageAction(message?: string, role?: string) {
    if (this.chatState !== ChatState.IDLE) return;
    let msg = (message ?? this.inputMessage).trim();
    if (msg.length === 0) {
      if (!message) this.setNewRandomPrompt();
      return;
    }
    if (!message) this.inputMessage = '';

    const msgRole = role ? role.toLowerCase() : 'user';
    if (msgRole === 'user' && msg) {
      const {textElement} = this.addMessage(msgRole, '...');
      textElement.innerHTML = await marked.parse(msg);
    }

    if (this.sendMessageHandler) {
      await this.sendMessageHandler(msg, msgRole);
    }

    if (!message) this.setNewRandomPrompt();
  }

  private async inputKeyDownAction(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.sendMessageAction();
    }
  }

  private async switchTo2D() {
    if (!this.is3DView) return;
    this.is3DView = false;
    await this.updateComplete;
  }

  private async switchTo3D() {
    if (this.is3DView) return;
    if (this.map2D && this.map3D) {
      const center = this.map2D.getCenter();
      (this.map3D as any).camera = {
        ...this.map3D.camera,
        center: {lat: center.lat(), lng: center.lng()},
      };
    }
    this.is3DView = true;
    await this.updateComplete;
    if (!this.map3D) this.initializeMap3D();
  }

  private async toggleLayer(layer: 'traffic' | 'transit' | 'bicycling') {
    switch (layer) {
      case 'traffic':
        this.showTrafficLayer = !this.showTrafficLayer;
        break;
      case 'transit':
        this.showTransitLayer = !this.showTransitLayer;
        break;
      case 'bicycling':
        this.showBicyclingLayer = !this.showBicyclingLayer;
        break;
    }
    if (
      (this.showTrafficLayer ||
        this.showTransitLayer ||
        this.showBicyclingLayer) &&
      this.is3DView
    ) {
      await this.switchTo2D();
    }
    this.updateAllLayers();
  }

  private async toggle3DView() {
    if (!this.is3DView) {
      this.showTrafficLayer = false;
      this.showTransitLayer = false;
      this.showBicyclingLayer = false;
      this.updateAllLayers();
      await this.switchTo3D();
    } else {
      await this.switchTo2D();
    }
  }

  private updateAllLayers() {
    if (this.map2D) {
      this.trafficLayer?.setMap(this.showTrafficLayer ? this.map2D : null);
      this.transitLayer?.setMap(this.showTransitLayer ? this.map2D : null);
      this.bicyclingLayer?.setMap(this.showBicyclingLayer ? this.map2D : null);
    }
  }

  render() {
    const initialCenter = '0,0,100';
    const initialRange = '20000000';
    const initialTilt = '45';
    const initialHeading = '0';

    return html`<div class="gdm-map-app">
      <div
        class="main-container"
        role="application"
        aria-label="Interactive Map Area">
        ${this.mapError
          ? html`<div
              class="map-error-message"
              role="alert"
              aria-live="assertive">
              ${this.mapError}
            </div>`
          : ''}

        <div class="map-controls">
          <button
            class="map-control-button ${classMap({
              active: this.showTrafficLayer,
            })}"
            @click=${() => this.toggleLayer('traffic')}>
            Traffic
          </button>
          <button
            class="map-control-button ${classMap({
              active: this.showTransitLayer,
            })}"
            @click=${() => this.toggleLayer('transit')}>
            Transit
          </button>
          <button
            class="map-control-button ${classMap({
              active: this.showBicyclingLayer,
            })}"
            @click=${() => this.toggleLayer('bicycling')}>
            Bicycling
          </button>
          <div class="view-toggle">
            <label for="view-switch" aria-label="Toggle 3D View">3D</label>
            <input
              type="checkbox"
              role="switch"
              id="view-switch"
              .checked=${this.is3DView}
              @change=${this.toggle3DView} />
          </div>
        </div>

        ${this.is3DView
          ? html` <gmp-map-3d
              id="mapContainer"
              style="height: 100%; width: 100%;"
              aria-label="Google Photorealistic 3D Map Display"
              mode="hybrid"
              center="${initialCenter}"
              heading="${initialHeading}"
              tilt="${initialTilt}"
              range="${initialRange}"
              internal-usage-attribution-ids="gmp_aistudio_threedmapjsmcp_v0.1_showcase"
              default-ui-disabled="true"
              role="application">
            </gmp-map-3d>`
          : html`<div
              id="mapContainer2D"
              style="height: 100%; width: 100%;"></div>`}
      </div>
      <div class="sidebar" role="complementary" aria-labelledby="chat-heading">
        <div class="selector" role="tablist" aria-label="Chat providers">
          <button
            id="geminiTab"
            role="tab"
            aria-selected=${this.selectedChatTab === ChatTab.GEMINI}
            aria-controls="chat-panel"
            class=${classMap({
              'selected-tab': this.selectedChatTab === ChatTab.GEMINI,
            })}
            @click=${() => {
              this.selectedChatTab = ChatTab.GEMINI;
            }}>
            <span id="chat-heading">Gemini</span>
          </button>
        </div>
        <div
          id="chat-panel"
          role="tabpanel"
          aria-labelledby="geminiTab"
          class=${classMap({
            tabcontent: true,
            showtab: this.selectedChatTab === ChatTab.GEMINI,
          })}>
          <div class="chat-messages" aria-live="polite" aria-atomic="false">
            ${this.messages}
            <div id="anchor"></div>
          </div>
          <div class="footer">
            <div
              id="chatStatus"
              aria-live="assertive"
              class=${classMap({hidden: this.chatState === ChatState.IDLE})}>
              ${this.chatState === ChatState.GENERATING
                ? html`${ICON_BUSY} Generating...`
                : html``}
              ${this.chatState === ChatState.THINKING
                ? html`${ICON_BUSY} Thinking...`
                : html``}
              ${this.chatState === ChatState.EXECUTING
                ? html`${ICON_BUSY} Executing...`
                : html``}
            </div>
            <div
              id="inputArea"
              role="form"
              aria-labelledby="message-input-label">
              <label id="message-input-label" class="hidden"
                >Type your message</label
              >
              <input
                type="text"
                id="messageInput"
                .value=${this.inputMessage}
                @input=${(e: InputEvent) => {
                  this.inputMessage = (e.target as HTMLInputElement).value;
                }}
                @keydown=${(e: KeyboardEvent) => {
                  this.inputKeyDownAction(e);
                }}
                placeholder="Type your message..."
                autocomplete="off"
                aria-labelledby="message-input-label"
                aria-describedby="sendButton-desc" />
              <button
                id="sendButton"
                @click=${() => {
                  this.sendMessageAction();
                }}
                aria-label="Send message"
                aria-describedby="sendButton-desc"
                ?disabled=${this.chatState !== ChatState.IDLE}
                class=${classMap({
                  disabled: this.chatState !== ChatState.IDLE,
                })}>
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  height="30px"
                  viewBox="0 -960 960 960"
                  width="30px"
                  fill="currentColor"
                  aria-hidden="true">
                  <path d="M120-160v-240l320-80-320-80v-240l760 320-760 320Z" />
                </svg>
              </button>
              <p id="sendButton-desc" class="hidden">
                Sends the typed message to the AI.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  }
}
