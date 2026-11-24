import { useState, useEffect, useCallback, useRef, useMemo, lazy, Suspense } from 'react'
import { useAppStore } from '@/store/appStore'
import { useStations } from '@/features/stations/model/useStations'
import { useZones } from '@/features/zones/model/useZones'
import { useTrackAppOpen } from '@/features/analytics/model/useTrack'
import { useStationLink } from '@/app/useStationLink'
import { MAP_DRIVING_ZOOM } from '@/config/map'
import { useGeolocation } from '@/hooks/useGeolocation'
import { distanceMeters, getBestStation, NEAR_RADIUS_METERS } from '@/shared/domain/geo'
import TopBar from '@/components/TopBar'
import MapView from '@/components/map/MapView'
import StationPanel from '@/components/panels/StationPanel'
import ReportPriceModal, { loadReportPriceModal } from '@/components/modals/ReportPriceModal'
import { usePrefetchOnIdle } from '@/app/usePrefetchOnIdle'
import MapLegend from '@/components/MapLegend'
import FilterChips from '@/components/FilterChips'
import BestPriceCard from '@/components/BestPriceCard'
import Toast from '@/components/Toast'
import { SessionNotice } from '@/features/auth/ui/SessionNotice'
import { InstallBanner } from '@/features/install/ui/InstallBanner'
import { cn } from '@/lib/utils'

// Velocidad: los modales no van en el bundle inicial; se descargan al abrirlos
const loadSpotlightModal = () => import('@/components/modals/SpotlightModal')
const SettingsModal = lazy(() => import('@/components/modals/SettingsModal'))
const SpotlightModal = lazy(loadSpotlightModal)
const TankCalculatorModal = lazy(() => import('@/components/modals/TankCalculatorModal'))
// Se precargan en segundo plano solo los que casi todos usan (reportar y buscar)
const PREFETCH = [loadReportPriceModal, loadSpotlightModal]

export default function App() {
  const { 
    selectedStation, 
    panelOpen, 
    setPanelOpen, 
    setSelectedStation, 
    defaultFuelType, 
    setDefaultFuelType 
  } = useAppStore()

  useTrackAppOpen()
  usePrefetchOnIdle(PREFETCH)
  const settingsModalOpen = useAppStore((state) => state.settingsModalOpen)
  const spotlightOpen = useAppStore((state) => state.spotlightOpen)
  const calculatorOpen = useAppStore((state) => state.calculatorOpen)
  const focusMap = useAppStore((state) => state.focusMap)

  // ── Data ──────────────────────────────────────────────────────────────────
  const { stations, loading, error } = useStations()
  const zones                        = useZones()
  const { position: userPos }        = useGeolocation({})

  // 3.2: enlace directo ?estacion=<id>&combustible=<tipo> y la URL al día con la estación abierta
  const openFromLink = useCallback((station, fuelType) => {
    if (fuelType) setDefaultFuelType(fuelType)
    setSelectedStation(station, 'link')
    focusMap([station.lat, station.lng], MAP_DRIVING_ZOOM)
  }, [setDefaultFuelType, setSelectedStation, focusMap])
  useStationLink({
    stations,
    ready: !loading,
    openStationId: panelOpen ? selectedStation?.id ?? null : null,
    fuelType: defaultFuelType,
    onOpen: openFromLink,
  })

  // Keep the selected station panel in sync with the freshest data
  const syncedStation = selectedStation
    ? stations.find(s => s.id === selectedStation.id) ?? selectedStation
    : null

  const selectedZone = syncedStation
    ? zones.find(z => z.id === syncedStation.zone_id)
    : null

  // ── Active filter state ───────────────────────────────────────────────────
  // Fuel type is now synced directly with global store (defaultFuelType)
  const [distanceMode, setDistanceMode] = useState('near') // 'all' | 'near'

  const filteredStations = useMemo(() => {
    if (distanceMode === 'all' || !userPos) return stations
    return stations.filter(s => distanceMeters(userPos, s) <= NEAR_RADIUS_METERS)
  }, [stations, distanceMode, userPos])

  // ── Map bounds → best price card ──────────────────────────────────────────
  const [mapBounds, setMapBounds] = useState(null)
  const [bestStation, setBestStation] = useState(null)
  const boundsTimerRef = useRef(null)

  const handleBoundsChange = useCallback((bounds) => {
    setMapBounds(bounds)
  }, [])

  // Recalculate best station with 400ms debounce
  useEffect(() => {
    if (boundsTimerRef.current) clearTimeout(boundsTimerRef.current)
    boundsTimerRef.current = setTimeout(() => {
      setBestStation(getBestStation(filteredStations, mapBounds, defaultFuelType))
    }, 400)
    return () => clearTimeout(boundsTimerRef.current)
  }, [filteredStations, mapBounds, defaultFuelType])

  // ── Keyboard shortcut Cmd+K / Ctrl+K ─────────────────────────────────────
  useEffect(() => {
    const handler = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        useAppStore.getState().setSpotlightOpen(true)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden font-body relative">
      <TopBar />

      <div className="flex-1 flex overflow-hidden relative">

        {/* ── Map ─────────────────────────────────────────────────────────── */}
        <div className={cn(
          'flex-1 relative transition-all duration-300',
          panelOpen ? 'sm:mr-[360px]' : ''
        )}>
          {/* Sin key: cambiar de combustible no vuelve a montar el mapa (se conservan centro y zoom) */}
          <MapView
            stations={filteredStations}
            zones={zones}
            onBoundsChange={handleBoundsChange}
          />
          {/* Filter Chips — elevated higher up */}
          <FilterChips
            activeFuelType={defaultFuelType}
            distanceMode={distanceMode}
            userPos={userPos}
            onFuelChange={setDefaultFuelType}
            onDistanceChange={setDistanceMode}
          />

          {/* Celular: mejor precio y leyenda apilados en una columna abajo, así la altura de una empuja
              a la otra y nunca se tapan; right-16 deja libre la columna de zoom y ubicación del mapa.
              Desde 1024 px (lg:contents) cada uno en su propia posición: entre 640 y ~930 px la tarjeta
              centrada alcanzaba a la leyenda, así que la columna se mantiene hasta lg. */}
          <div data-testid="map-dock" className="pointer-events-none absolute left-4 right-16 bottom-6 z-[400] flex flex-col items-start gap-3 lg:contents">
            {!panelOpen && (
              <BestPriceCard
                station={bestStation}
                fuelType={defaultFuelType}
                userPos={userPos}
                onSelect={(s) => setSelectedStation(s)}
              />
            )}
            <MapLegend loading={loading} />
          </div>

          {/* Loading overlay */}
          {loading && (
            <div className="absolute inset-0 z-[300] flex items-center justify-center bg-surface/60 backdrop-blur-sm">
              <div className="flex flex-col items-center gap-3">
                <div className="w-8 h-8 border-2 border-fuel-500 border-t-transparent rounded-full animate-spin" />
                <span className="text-sm text-fuel-500 font-mono">Cargando estaciones…</span>
              </div>
            </div>
          )}

          {/* Connection error banner */}
          {error && !loading && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-[300] bg-red-500/90 text-white text-xs font-mono px-4 py-2 rounded-xl shadow-lg whitespace-nowrap">
              Error de conexión: {error}
            </div>
          )}
        </div>

        {/* ── Side panel ──────────────────────────────────────────────────── */}
        <div className={cn(
          'fixed sm:absolute right-0 top-14 sm:top-0 bottom-0 w-full sm:w-[360px]',
          'transition-transform duration-300 z-[400]',
          panelOpen ? 'translate-x-0' : 'translate-x-full'
        )}>
          {syncedStation && (
            <StationPanel
              station={syncedStation}
              zoneData={selectedZone}
            />
          )}
        </div>

        {/* Mobile backdrop */}
        {panelOpen && (
          <div
            className="fixed top-14 inset-x-0 bottom-0 bg-black/50 z-[390] sm:hidden"
            onClick={() => setPanelOpen(false)}
          />
        )}
      </div>

      {/* ── Modals & toasts ─────────────────────────────────────────────── */}
      <ReportPriceModal station={syncedStation} />
      <Suspense fallback={null}>
        {settingsModalOpen && <SettingsModal />}
        {spotlightOpen && (
          <SpotlightModal
            stations={filteredStations}
            activeFuelType={defaultFuelType}
            userPos={userPos}
            onSelect={(s) => setSelectedStation(s, 'search')}
          />
        )}
        {calculatorOpen && <TankCalculatorModal />}
      </Suspense>
      {/* Avisos bajo la barra superior, apilados para que nunca se tapen entre sí */}
      <div className="pointer-events-none fixed inset-x-4 top-16 z-[900] mx-auto flex max-w-md flex-col gap-2">
        <SessionNotice />
        <InstallBanner />
      </div>
      <Toast />
    </div>
  )
}
