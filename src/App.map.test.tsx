import { act, configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'
import { AppProviders } from './app/AppProviders'
import { createMockRepositories } from './app/repositories'
import { createMockStationsRepository } from './features/stations/api/mockStationsRepository'
import type { Station } from './features/stations/api/types'
import { useAppStore } from './store/appStore'
import { station, stationFields } from './test/fixtures/stations'
import { createTestQueryClient } from './test/renderWithProviders'

// Integración con módulos diferidos (recharts, modales): con la cobertura activa, su primera
// transformación puede pasar de 1 s, el tiempo por defecto de findBy/waitFor. Solo en este archivo.
configure({ asyncUtilTimeout: 5000 })

// 2.4: lo que el mapa recibe y cuántas veces se monta, sin depender de Leaflet en jsdom
const mapView = vi.hoisted(() => ({ mounts: 0, stationIds: [] as string[] }))

vi.mock('@/components/map/MapView', () => ({
  default: function MapViewProbe({ stations, onBoundsChange }: { stations: readonly Station[]; onBoundsChange: (bounds: unknown) => void }) {
    useEffect(() => {
      mapView.mounts += 1
      // Como Leaflet al cargar: informa los límites visibles (aquí, todo) para calcular el mejor precio
      onBoundsChange({ contains: () => true })
    }, [onBoundsChange])
    mapView.stationIds = stations.map((s) => s.id)
    return null
  },
}))

// El usuario está en el centro de Barranquilla
vi.mock('@/hooks/useGeolocation', () => ({
  useGeolocation: () => ({ position: { lat: 10.98, lng: -74.8, accuracy: 10 } }),
}))

const near = station({ ...stationFields({ id: 'cerca', lat: 10.985, lng: -74.805 }) })
const far = station({ ...stationFields({ id: 'lejos', lat: 4.6, lng: -74.08 }) }) // Bogotá

function renderApp(stations: readonly Station[] = [near, far]) {
  const repositories = { ...createMockRepositories(0), stations: createMockStationsRepository([...stations], 0) }
  render(
    <AppProviders repositories={repositories} queryClient={createTestQueryClient()}>
      <App />
    </AppProviders>,
  )
  return userEvent.setup()
}

beforeEach(() => {
  mapView.mounts = 0
  mapView.stationIds = []
})

/** El store es JS legado (hasta la 0.5): se tipa aquí solo lo que el test lee. */
interface LinkState {
  readonly selectedStation: { readonly id: string } | null
  readonly panelOpen: boolean
  readonly selectionSource: string
  readonly defaultFuelType: string
  readonly mapCenter: readonly number[]
  readonly mapFocusZoom: number | null
  readonly setPanelOpen: (open: boolean) => void
}
const appState = () => useAppStore.getState() as LinkState

describe('Enlace directo a una estación (3.2)', () => {
  beforeEach(() => {
    useAppStore.setState({ selectedStation: null, panelOpen: false, selectionSource: 'map', defaultFuelType: 'corriente', mapFocusZoom: null })
  })

  afterEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('?estacion=&combustible= abre el panel de esa estación con su combustible y enfoca el mapa', async () => {
    window.history.replaceState(null, '', '/?estacion=lejos&combustible=diesel')
    renderApp()
    await waitFor(() => {
      expect(appState()).toMatchObject({ selectedStation: { id: 'lejos' }, panelOpen: true, selectionSource: 'link', defaultFuelType: 'diesel' })
    })
    expect(appState()).toMatchObject({ mapCenter: [far.lat, far.lng], mapFocusZoom: 16 })
    expect(window.location.search).toBe('?estacion=lejos&combustible=diesel')
    act(() => {
      appState().setPanelOpen(false)
    })
    expect(window.location.search).toBe('')
  })

  it('un id que no existe abre el mapa normal, sin errores, y limpia la URL', async () => {
    window.history.replaceState(null, '', '/?estacion=no-existe&combustible=extra')
    renderApp()
    await waitFor(() => {
      expect(window.location.search).toBe('')
    })
    expect(appState()).toMatchObject({ selectedStation: null, panelOpen: false, defaultFuelType: 'corriente' })
  })
})

describe('Modales diferidos (velocidad de carga)', () => {
  afterEach(() => {
    useAppStore.setState({ calculatorOpen: false })
  })

  it('configuración y búsqueda se descargan al abrirlas desde la barra superior', async () => {
    const user = renderApp()
    await screen.findByTestId('map-dock')
    expect(screen.queryByText('Combustible por defecto')).not.toBeInTheDocument()
    await user.click(screen.getByTitle('Configuración'))
    expect(await screen.findByText('Combustible por defecto')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    act(() => {
      useAppStore.setState({ settingsModalOpen: false })
    })
    await user.click(screen.getByTitle('Buscar estación (Cmd+K)'))
    const search = await screen.findByPlaceholderText('Buscar estación, empresa, barrio...')
    await user.type(search, 'Terpel')
    act(() => {
      useAppStore.setState({ spotlightOpen: false })
    })
  })

  it('el historial de una estación se descarga al abrir su pestaña', async () => {
    const user = renderApp()
    act(() => {
      useAppStore.setState({ selectedStation: near, panelOpen: true })
    })
    await user.click(await screen.findByRole('button', { name: /Historial/i }))
    expect(await screen.findByText(/Sin reportes en los últimos/)).toBeInTheDocument()
    act(() => {
      useAppStore.setState({ selectedStation: null, panelOpen: false })
    })
  })

  it('la calculadora no se monta hasta abrirla; al abrirla se descarga y aparece', async () => {
    const user = renderApp()
    await screen.findByTestId('map-dock')
    expect(screen.queryByText('Compartir en WhatsApp')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /Calcular/ }))
    expect(await screen.findByText('Compartir en WhatsApp')).toBeInTheDocument()
  })
})

describe('Mejor precio y leyenda en el celular (S0.2)', () => {
  it('van apilados en la misma columna (tarjeta arriba, leyenda abajo), sin alturas fijas que se desfasen', async () => {
    renderApp()
    const dock = await screen.findByTestId('map-dock')
    await waitFor(() => {
      expect(dock.children).toHaveLength(2)
    })
    const [card, legend] = [...dock.children]
    expect(card).toHaveTextContent('Mejor precio')
    expect(legend).toHaveTextContent('Visor')
    // La causa del bug: la tarjeta adivinaba la altura de la leyenda con bottom-[80px]/bottom-[240px]
    expect(card?.className).not.toMatch(/(^|\s)bottom-\[/)
    // Apiladas hasta 1024 px: entre 640 y ~930 px la tarjeta centrada alcanzaba a la leyenda
    expect(dock.className).toMatch(/(^|\s)lg:contents(\s|$)/)
    expect(dock.className).not.toMatch(/(^|\s)sm:contents(\s|$)/)
  })
})

describe('Tarjeta "Mejor precio" de alto fijo', () => {
  it('sin servicios, la fila de íconos igual ocupa su lugar (la tarjeta no cambia de alto)', async () => {
    const withoutServices = station({ ...stationFields({ id: 'cerca', lat: 10.985, lng: -74.805, svc_tienda: false }) })
    renderApp([withoutServices, far])
    const row = await screen.findByTestId('best-services')
    expect(row.children).toHaveLength(0)
    expect(row.className).toMatch(/(^|\s)h-4(\s|$)/)
  })

  it('con servicios, los íconos van en esa misma fila', async () => {
    renderApp()
    const row = await screen.findByTestId('best-services')
    expect(row.children.length).toBeGreaterThan(0)
  })
})

describe('Compartir desde "Mejor precio" (3.3)', () => {
  // El precio de prueba se confirmó el 13 nov: con la fecha real, pasado unos días sería "viejo" y la
  // app mostraría el oficial. Se fija el reloj para que el test no dependa del día en que se corre.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-11-14T15:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sin hoja nativa (escritorio) abre WhatsApp con el precio y el enlace directo a la estación', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const user = renderApp()
    const dock = await screen.findByTestId('map-dock')
    const share = await within(dock).findByRole('button', { name: 'Compartir' })
    await user.click(share)
    await waitFor(() => {
      expect(open).toHaveBeenCalledOnce()
    })
    const [url] = open.mock.calls[0] ?? []
    const text = decodeURIComponent(String(url).replace('https://wa.me/?text=', ''))
    expect(text).toMatch(/^⛽ Corriente a \$15\.900\/galón en Terpel El Recreo/)
    expect(text).toContain('?estacion=cerca&combustible=corriente')
  })
})

describe('App y el mapa (2.4)', () => {
  it('"Cercano" filtra los marcadores del mapa, no solo la tarjeta', async () => {
    const user = renderApp()
    await waitFor(() => {
      expect(mapView.stationIds).toEqual(['cerca'])
    })
    await user.click(screen.getByRole('button', { name: 'Todo' }))
    await waitFor(() => {
      expect(mapView.stationIds).toEqual(['cerca', 'lejos'])
    })
    await user.click(screen.getByRole('button', { name: 'Cercano' }))
    await waitFor(() => {
      expect(mapView.stationIds).toEqual(['cerca'])
    })
  })

  it('cambiar de combustible no vuelve a montar el mapa (conserva centro y zoom)', async () => {
    const user = renderApp()
    await waitFor(() => {
      expect(mapView.stationIds).toEqual(['cerca'])
    })
    expect(mapView.mounts).toBe(1)
    await user.click(screen.getByRole('button', { name: 'Extra' }))
    await user.click(screen.getByRole('button', { name: 'Diésel' }))
    expect(mapView.mounts).toBe(1)
  })
})
