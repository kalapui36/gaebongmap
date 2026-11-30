import { useEffect, useRef, useState } from 'react'
import { CampusScene } from './CampusScene.js'

const STATUS = {
  loading: '3D 모델을 불러오는 중',
  ground: '운동장 눈높이',
  ascending: '조감으로 올라가는 중',
  aerial: '캠퍼스 전체 조감',
  descending: '운동장으로 내려가는 중',
}

const HINTS = {
  ground: { touch: '끌어서 둘러보기 · 두 손가락으로 확대 · 두 번 눌러 그쪽으로 걷기', mouse: '방향키로 걷기 · 끌어서 둘러보기 · 휠로 확대 · 두 번 클릭해 그쪽으로 걷기' },
  aerial: { touch: '한 손가락으로 끌어 돌리기 · 두 손가락으로 확대', mouse: '끌거나 방향키로 돌리기 · 휠로 확대 · 두 번 클릭하면 가까이' },
}

const Icon = ({ d }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={d} />
  </svg>
)
const ICONS = {
  up: 'M12 4l7 7h-5v9h-4v-9H5z',
  down: 'M12 20l-7-7h5V4h4v9h5z',
  rotL: 'M7.1 8.5A7 7 0 1 1 5 13H3a9 9 0 1 0 2.6-6.4L3.5 4.5V10h5.5z',
  rotR: 'M16.9 8.5A7 7 0 1 0 19 13h2a9 9 0 1 1-2.6-6.4l2.1-2.1V10H15z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
  minus: 'M5 11h14v2H5z',
  play: 'M8 5v14l11-7z',
  pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
  home: 'M12 4l8 7h-3v8h-4v-5h-2v5H7v-8H4z',
}

export default function App() {
  const mountRef = useRef(null)
  const sceneRef = useRef(null)
  const [state, setState] = useState('loading')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [spinning, setSpinning] = useState(false)
  const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches

  useEffect(() => {
    const scene = new CampusScene(mountRef.current, {
      onState: setState,
      onProgress: setProgress,
      onError: setError,
      onAutoRotate: setSpinning,
    })
    sceneRef.current = scene
    window.__campus = scene // 확인용
    return () => {
      scene.dispose()
      sceneRef.current = null
    }
  }, [])

  const s = () => sceneRef.current
  const moving = state === 'ascending' || state === 'descending'
  const aerial = state === 'aerial'
  const pct = Math.round(progress * 100)
  // 눈높이 상태(올라가는 중 포함)와 조감 상태(내려가는 중 포함)에 따라 조작부를 바꾼다
  const ground = state === 'ground' || state === 'ascending'
  const usable = state === 'ground' || aerial

  return (
    <div className="app" data-state={state}>
      <div ref={mountRef} className="stage" />

      <header className="plate">
        <p className="plate-eyebrow">서울특별시 구로구 · 1차 외부 미리보기</p>
        <h1 className="plate-title">서울개봉초등학교</h1>
        <p className="plate-status" aria-live="polite">
          <span className={`dot ${moving ? 'is-moving' : ''}`} aria-hidden="true" />
          {STATUS[state]}
        </p>
      </header>

      {state === 'loading' && !error && (
        <div className="loader" role="status">
          <div className="loader-bar">
            <span style={{ width: `${pct}%` }} />
          </div>
          <p>캠퍼스 모델 불러오는 중 · {pct}%</p>
        </div>
      )}
      {error && (
        <div className="loader is-error" role="alert">
          <p>{error}</p>
        </div>
      )}

      <nav className="dock" aria-label="시점 이동">
        {state !== 'loading' && (
          <>
            <p className="hint">{HINTS[ground ? 'ground' : 'aerial'][isTouch ? 'touch' : 'mouse']}</p>
            <div className="tools" role="group" aria-label={ground ? '눈높이 둘러보기' : '조감 조작'}>
              <button type="button" className="tool" onClick={() => s()?.rotateBy(-45)} disabled={!usable} aria-label={ground ? '왼쪽 보기' : '왼쪽으로 돌리기'}>
                <Icon d={ICONS.rotL} />
              </button>
              {!ground && (
                <button
                  type="button"
                  className={`tool tool-wide ${spinning ? 'is-on' : ''}`}
                  onClick={() => s()?.setAutoRotate(!spinning)}
                  disabled={!aerial}
                  aria-pressed={spinning}
                  aria-label={spinning ? '자동 회전 멈추기' : '자동 회전'}
                >
                  <Icon d={spinning ? ICONS.pause : ICONS.play} />
                  <span className="tool-label">{spinning ? '멈추기' : '자동 회전'}</span>
                </button>
              )}
              <button type="button" className="tool" onClick={() => s()?.rotateBy(45)} disabled={!usable} aria-label={ground ? '오른쪽 보기' : '오른쪽으로 돌리기'}>
                <Icon d={ICONS.rotR} />
              </button>
              <span className="tools-sep" aria-hidden="true" />
              <button type="button" className="tool" onClick={() => s()?.zoomBy(1.3)} disabled={!usable} aria-label="축소">
                <Icon d={ICONS.minus} />
              </button>
              <button type="button" className="tool" onClick={() => s()?.zoomBy(0.75)} disabled={!usable} aria-label="확대">
                <Icon d={ICONS.plus} />
              </button>
              <span className="tools-sep" aria-hidden="true" />
              <button type="button" className="tool" onClick={() => s()?.resetView()} disabled={!usable} aria-label={ground ? '처음 자리로' : '처음 구도로'}>
                <Icon d={ICONS.home} />
              </button>
            </div>
          </>
        )}
        <div className="dock-row">
          {(state === 'ground' || state === 'ascending' || state === 'loading') && (
            <button type="button" className="btn btn-primary" onClick={() => s()?.showOverview()} disabled={state !== 'ground'}>
              <Icon d={ICONS.up} />
              전체 보기
            </button>
          )}
          {(aerial || state === 'descending') && (
            <button type="button" className="btn btn-primary" onClick={() => s()?.returnToPlayground()} disabled={!aerial}>
              <Icon d={ICONS.down} />
              운동장으로 돌아가기
            </button>
          )}
        </div>
      </nav>
    </div>
  )
}
