/**
 * Attaches smooth rAF-batched mouse drag-to-scroll with release momentum glide
 * to a horizontally scrollable rail container.
 */
export function attachHorizontalDragScroll(scroller: HTMLDivElement): void {
  const DRAG_THRESHOLD_PX = 5;
  const VELOCITY_WINDOW_MS = 100;
  const RELEASE_PAUSE_CUTOFF_MS = 85;
  const MIN_GLIDE_VELOCITY = 0.08;
  const MAX_GLIDE_VELOCITY = 3.2;
  const STOP_VELOCITY = 0.025;
  const FRICTION_PER_FRAME = 0.925;

  let activePointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let startScrollLeft = 0;
  let pendingScrollLeft = 0;
  let isDragging = false;
  let hasDragged = false;
  let suppressClickUntil = 0;

  let samples: Array<{ x: number; t: number }> = [];
  let velocity = 0;
  let dragRafId: number | null = null;
  let momentumRafId: number | null = null;

  const cancelAnimations = (): void => {
    if (dragRafId !== null) {
      cancelAnimationFrame(dragRafId);
      dragRafId = null;
    }
    if (momentumRafId !== null) {
      cancelAnimationFrame(momentumRafId);
      momentumRafId = null;
    }
    scroller.classList.remove("is-gliding");
  };

  const maxScrollLeft = (): number => Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  const clampScrollLeft = (value: number): number => Math.min(maxScrollLeft(), Math.max(0, value));

  const flushPendingScroll = (): void => {
    dragRafId = null;
    scroller.scrollLeft = clampScrollLeft(pendingScrollLeft);
  };

  const computeReleaseVelocity = (now: number): number => {
    if (samples.length < 2) return 0;
    const latest = samples[samples.length - 1];
    if (now - latest.t > RELEASE_PAUSE_CUTOFF_MS) return 0;
    const oldest = samples[0];
    const dt = latest.t - oldest.t;
    if (dt < 8) return 0;
    return Math.max(-MAX_GLIDE_VELOCITY, Math.min(MAX_GLIDE_VELOCITY, (oldest.x - latest.x) / dt));
  };

  const startMomentum = (): void => {
    let virtualScrollLeft = scroller.scrollLeft;
    let prevFrameTime = performance.now();
    scroller.classList.add("is-gliding");
    const step = (now: number): void => {
      if (!scroller.isConnected) {
        scroller.classList.remove("is-gliding");
        momentumRafId = null;
        return;
      }
      const dt = Math.min(34, Math.max(1, now - prevFrameTime));
      prevFrameTime = now;
      virtualScrollLeft = clampScrollLeft(virtualScrollLeft + velocity * dt);
      const hitEdge = (virtualScrollLeft <= 0 && velocity < 0) || (virtualScrollLeft >= maxScrollLeft() && velocity > 0);
      scroller.scrollLeft = virtualScrollLeft;
      velocity *= Math.pow(FRICTION_PER_FRAME, dt / 16.667);
      if (hitEdge || Math.abs(velocity) < STOP_VELOCITY) {
        velocity = 0;
        scroller.classList.remove("is-gliding");
        momentumRafId = null;
        return;
      }
      momentumRafId = requestAnimationFrame(step);
    };
    momentumRafId = requestAnimationFrame(step);
  };

  const finishDrag = (e: PointerEvent): void => {
    if (activePointerId !== e.pointerId) return;
    activePointerId = null;
    if (scroller.hasPointerCapture?.(e.pointerId)) {
      try {
        scroller.releasePointerCapture(e.pointerId);
      } catch {
        // 释放指针捕获失败时安全忽略
      }
    }
    scroller.classList.remove("is-dragging");
    if (hasDragged) {
      suppressClickUntil = performance.now() + 120;
      if (dragRafId !== null) {
        cancelAnimationFrame(dragRafId);
        flushPendingScroll();
      }
      velocity = computeReleaseVelocity(performance.now());
      if (Math.abs(velocity) >= MIN_GLIDE_VELOCITY) {
        startMomentum();
      } else {
        velocity = 0;
      }
    }
    samples = [];
    isDragging = false;
    hasDragged = false;
  };

  scroller.addEventListener("pointerdown", (e: PointerEvent) => {
    if (e.pointerType && e.pointerType !== "mouse") return;
    if (e.button !== 0) return;
    const target = e.target as Element | null;
    if (target?.closest?.("button, a, summary, input, textarea, select")) return;

    cancelAnimations();
    velocity = 0;
    activePointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    samples = [{ x: e.clientX, t: performance.now() }];
    startScrollLeft = scroller.scrollLeft;
    pendingScrollLeft = startScrollLeft;
    isDragging = true;
    hasDragged = false;
  });

  scroller.addEventListener("pointermove", (e: PointerEvent) => {
    if (!isDragging || activePointerId !== e.pointerId) return;
    if (scroller.scrollWidth <= scroller.clientWidth) return;

    const dxTotal = e.clientX - startX;
    const dyTotal = e.clientY - startY;
    if (!hasDragged) {
      if (Math.hypot(dxTotal, dyTotal) < DRAG_THRESHOLD_PX) return;
      if (Math.abs(dyTotal) > Math.abs(dxTotal) * 1.4 && Math.abs(dxTotal) < 12) {
        activePointerId = null;
        isDragging = false;
        samples = [];
        return;
      }
      hasDragged = true;
      scroller.classList.add("is-dragging");
      scroller.setPointerCapture?.(e.pointerId);
    }

    const now = performance.now();
    samples.push({ x: e.clientX, t: now });
    while (samples.length > 2 && now - samples[0].t > VELOCITY_WINDOW_MS) {
      samples.shift();
    }

    pendingScrollLeft = startScrollLeft - dxTotal;
    if (dragRafId === null) {
      dragRafId = requestAnimationFrame(flushPendingScroll);
    }
  });

  scroller.addEventListener("pointerup", finishDrag);
  scroller.addEventListener("pointercancel", finishDrag);
  scroller.addEventListener("dragstart", (e: DragEvent) => {
    e.preventDefault();
  });
  scroller.addEventListener("click", (e: MouseEvent) => {
    if (performance.now() <= suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, { capture: true });
}
