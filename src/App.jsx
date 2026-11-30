import { useEffect, useRef, useState } from 'react'
import { CampusScene } from './CampusScene.js'

const STATUS = {
  loading: '3D 모델을 불러오는 중',
  ground: '운동장 눈높이',
  ascending: '조감으로 올라가는 중',
  aerial: '캠퍼스 전체 조감',
  descending: '운동장으로 내려가는 중',
}

export default function App() {
  const mountRef = useRef(null)
  const sceneRef = useRef(null)
  const [state, setState] = useState('loading')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches

  useEffect(() => {
    const scene = new CampusScene(mountRef.current, {
      onState: setState,
      onProgress: setProgress,
      onError: setError,
    })
    sceneRef.current = scene
    window.__campus = scene // 확인용
    return () => {
      scene.dispose()
      sceneRef.current = null
    }
  }, [])

  const moving = state === 'ascending' || state === 'descending'
  const pct = Math.round(progress * 100)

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
        {state === 'aerial' && (
          <p className="hint">
            {isTouch ? '한 손가락으로 돌리기 · 두 손가락으로 확대·이동' : '드래그로 돌리기 · 휠로 확대 · 오른쪽 드래그로 이동'}
          </p>
        )}
        <div className="dock-row">
          {(state === 'ground' || state === 'ascending' || state === 'loading') && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => sceneRef.current?.showOverview()}
              disabled={state !== 'ground'}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3l6 6h-4v8H8V9H4z" /></svg>
              전체 보기
            </button>
          )}
          {(state === 'aerial' || state === 'descending') && (
            <>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => sceneRef.current?.returnToPlayground()}
                disabled={state !== 'aerial'}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17l-6-6h4V3h4v8h4z" /></svg>
                운동장으로 돌아가기
              </button>
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => sceneRef.current?.resetAerialView()}
                disabled={state !== 'aerial'}
              >
                처음 구도
              </button>
            </>
          )}
        </div>
      </nav>
    </div>
  )
}
