// Review is a read-only stage. Keep the three stored task lane IDs unchanged.
export const stages = [
  { lane:0, name:"To do" }, { lane:1, name:"In progress", short:"Active" },
  { lane:null, name:"Review" }, { lane:2, name:"Done" }
]

export function columns({ cards, native }) {
  const lists = stages.map(() => [])
  for (const card of cards) {
    const stage = card.run?.state === "review" ? 2 : card.lane === 2 ? 3 : card.lane
    lists[stage].push({ key:card.id, task:card, title:card.title, updated:card.updated })
  }
  for (const run of native || []) {
    const complete = run.status === "completed" && run.workers.every(w => w.status === "completed" && !w.partial)
    const stage = run.status === "running" ? 1 : complete ? 3 : 2
    lists[stage].push({ key:"native-" + run.id, report:run, title:run.title || "Native swarm", updated:run.updatedAt })
  }
  return lists.map(list => list.sort((a,b) => b.updated - a.updated))
}

const ease = "cubic-bezier(.2,.72,.18,1)"
const rect = el => el.getBoundingClientRect()
const center = box => box.left + box.width / 2
const visible = (box, area) => center(box) >= area.left && center(box) <= area.right &&
  Math.min(box.bottom, area.bottom, innerHeight) - Math.max(box.top, area.top, 0) >= Math.min(box.height*.65,96)

// A normal transform clips at each column's scroll boundary. Fly an inert copy
// above the columns and let the real card own its final layout and keyboard focus.
function fly({ old, start, tone }, end, toCard, duration, play) {
  const copy = old.cloneNode(true)
  copy.inert = true
  copy.setAttribute("aria-hidden", "true")
  copy.classList.add("flight")
  // Retain the original width when redirecting a flight. Rewrapping its text
  // at every waypoint would make a shrinking card taller than its destination.
  const width = parseFloat(old.style.width) || start.width
  Object.assign(copy.style, { left:start.left+"px", top:start.top+"px", width:width+"px",
    transformOrigin:"0 0" })
  copy.style.setProperty("--tone",tone)
  document.body.append(copy)
  const dx = center(end) - center(start)
  const dy = toCard ? end.top - start.top : end.top + end.height/2 - start.top
  const lift = Math.min(46, 18 + Math.hypot(dx,dy)*.047)
  // Sample one continuous arc. A single easing controls the entire flight,
  // so it never pauses at its apex or teleports into the new column.
  const path = Array.from({length:13}, (_,i) => {
    const t = i/12, arch = 4*t*(1-t)
    const scale = (start.width*(1-t) + end.width*t*(toCard ? 1 : .26))/width + .036*arch
    const x = dx*t + (start.width-scale*width)/2
    const y = dy*t - lift*arch
    return { transform:`translate(${x}px,${y}px) scale(${scale})`, opacity:Math.min(1, (1-t)*9) }
  })
  play(copy,path,{duration,easing:"cubic-bezier(.37,.05,.2,1)"},old.dataset.key)
}

export function kanban(rail, tabs, create, draw, announce) {
  const lanes = stages.map((stage,i) => {
    const lane = create(stage,i)
    rail.append(lane)
    const tab = document.createElement("button")
    tab.append(stage.short || stage.name, document.createElement("span"))
    tab.onclick = () => jump(i)
    tabs.append(tab)
    return {lane, tab, list:lane.querySelector(".stack"), count:lane.querySelector("h3 span")}
  })
  let selected, requested, initial, entries = new Map(), movingUntil = 0
  const reduced = matchMedia("(prefers-reduced-motion: reduce)")
  const playing = new Map(), ghosts = new Map()
  function play(el, frames, timing, key) {
    const animation = el.animate(frames,timing)
    const clear = () => {
      if (key) {
        el.remove()
        if (ghosts.get(key) === el) ghosts.delete(key)
      }
      playing.delete(animation)
    }
    if (key) ghosts.set(key,el)
    playing.set(animation,clear)
    animation.onfinish = animation.oncancel = clear
  }
  function cancel() {
    for (const [animation,clear] of playing) { animation.cancel(); clear() }
  }
  const position = i => lanes[i].lane.offsetLeft - lanes[0].lane.offsetLeft
  function jump(i, card, instant = false) {
    const behavior = instant || reduced.matches ? "instant" : "smooth"
    requested = i
    rail.scrollTo({left:position(i),behavior})
    locate()
    const {list} = lanes[i]
    if (card) {
      if (rect(rail).top < 0 || rect(rail).top > innerHeight - 160) rail.scrollIntoView({block:"center",behavior})
      list.scrollTo({top:card.offsetTop - 5,behavior})
      card.querySelector("button")?.focus({preventScroll:true})
    }
  }
  function locate() {
    if (!rail.clientWidth) return
    const overflow = rail.scrollWidth > rail.clientWidth + 1
    tabs.hidden = !overflow
    if (!overflow) return
    const max = rail.scrollWidth - rail.clientWidth
    // Several tabs can share the last snap point when two or three lanes fit.
    const index = requested != null && Math.abs(rail.scrollLeft-Math.min(max,position(requested))) < 2 ? requested :
      rail.scrollLeft >= max-2 ? lanes.length-1 : Math.max(0,Math.round(rail.scrollLeft/position(1)))
    if (index !== selected) {
      lanes[selected]?.tab.removeAttribute("aria-current")
      lanes[index].tab.setAttribute("aria-current","true")
      selected = index
    }
  }
  rail.addEventListener("scroll",locate,{passive:true})
  const held = new Set()
  rail.addEventListener("pointerdown",e => { held.add(e.pointerId); requested = null; cancel() })
  for (const event of ["pointerup","pointercancel"])
    window.addEventListener(event,e => held.delete(e.pointerId),true)
  window.addEventListener("blur",() => held.clear())
  window.addEventListener("scroll", e => {
    if (e.target !== document && !rail.contains(e.target)) return
    movingUntil = performance.now()+130
    cancel()
  },{capture:true,passive:true})
  window.addEventListener("resize",cancel)
  document.addEventListener("visibilitychange",cancel)
  // A status change can replace the button a native dialog would restore.
  function restore(key, action) {
    const entry = entries.get(key)
    const target = entry && [...entry.card.querySelectorAll("button,select")].find(b => b.className === action)
    if (entry && !tabs.hidden && !visible(rect(entry.card),rect(rail)))
      lanes[entry.i].tab.focus({preventScroll:true})
    else (target || entry?.card.querySelector("button") || rail).focus({preventScroll:true})
  }
  document.addEventListener("focusin", e => {
    const dialog = e.target.closest("dialog")
    if (!dialog) return
    cancel()
    const opener = e.relatedTarget
    if (opener && rail.contains(opener)) {
      const key = opener.closest("article")?.dataset.key
      if (key) dialog.addEventListener("close", () => {
        if (!dialog.open && (document.activeElement === document.body || dialog.contains(document.activeElement)))
          restore(key,opener.className)
      }, { once:true })
    }
  })
  reduced.addEventListener("change",cancel)
  function measure() {
    if (!rail.clientWidth) return
    locate()
    if (initial != null) {
      const left = position(initial)-rail.scrollLeft
      if (!tabs.hidden && (left < 0 || left+lanes[initial].lane.clientWidth > rail.clientWidth)) jump(initial,null,true)
      initial = null
    }
  }
  new ResizeObserver(measure).observe(rail)

  return function update(state, {filterChanged = false} = {}) {
    const groups = columns(state)
    const next = new Map(), moves = []
    const scroll = rail.scrollLeft, offsets = lanes.map(({list}) => list.scrollTop)
    const focus = document.activeElement, focused = focus?.closest("article")
    const action = focus?.className
    const showing = !filterChanged && rail.clientWidth && !document.hidden && !document.querySelector("dialog[open]")
    const motion = showing && !held.size && !reduced.matches && typeof rail.animate === "function" && performance.now() > movingUntil
    const progress = []
    for (const [i,group] of groups.entries()) {
      for (const item of group) {
        const old = entries.get(item.key)
        const signature = JSON.stringify([state.runner, item.task || item.report])
        const card = old?.signature === signature ? old.card : draw(item)
        if (card !== old?.card) card.dataset.key = item.key
        next.set(item.key,{ card, signature, i })
        const newRun = !old && entries.size && item.report?.status === "running"
        if (showing && (newRun || old && old.i !== i)) {
          // A second status may arrive before the first flight has landed.
          const source = ghosts.get(item.key) || old?.card
          moves.push({ ...item, i, card, old:source, start:source && rect(source),
            tone:source && getComputedStyle(source).getPropertyValue("--tone") })
        } else if (motion && old && item.report?.status === "running" && old.card !== card) {
          const voices = old.card.querySelectorAll(".voices span")
          card.querySelectorAll(".voices span").forEach((voice,j) => {
            if (voice.matches(".completed") && voices[j]?.matches(".running")) progress.push(voice)
          })
        }
      }
    }
    const animate = motion && moves.length && moves.length <= 3
    if (!motion) cancel()
    // Only measure the neighboring cards visible in the affected stacks.
    const neighbors = new Map()
    if (animate) for (const i of new Set(moves.flatMap(m => [m.i,entries.get(m.key)?.i]))) {
      if (i == null) continue
      const {list} = lanes[i]
      const top = list.scrollTop, bottom = top + list.clientHeight
      for (const el of list.children) {
        if (el.offsetTop > bottom) break
        if (el.offsetTop + el.offsetHeight >= top && next.get(el.dataset.key)?.card === el)
          neighbors.set(el,el.offsetTop)
      }
    }
    for (const [key,{card,i}] of entries) if (next.get(key)?.card !== card) {
      const replacement = next.get(key)
      // Worker progress can redraw a destination mid-flight. Preserve its timeline.
      if (motion && replacement?.i === i) {
        for (const animation of playing.keys()) if (animation.effect?.target === card)
          animation.effect.target = replacement.card
        card.remove()
        continue
      }
      card.remove()
      const ghost = ghosts.get(key)
      if (ghost) {
        ghost.getAnimations().forEach(a => a.cancel())
        ghost.remove()
        ghosts.delete(key)
      }
    }
    for (const [i,{list, count, tab}] of lanes.entries()) {
      const group = groups[i], size = group.length
      if (count.textContent !== String(size)) {
        count.textContent = size
        tab.lastChild.textContent = size
      }
      let before = list.firstElementChild
      for (const item of group) {
        const card = next.get(item.key).card
        if (card !== before) list.insertBefore(card, before)
        else before = before.nextElementSibling
      }
    }
    for (const [i,{list}] of lanes.entries())
      if (filterChanged || offsets[i]) list.scrollTop = filterChanged ? 0 : offsets[i]
    if (filterChanged) initial = [0,1,2,3].find(i => groups[i].length)
    else if (!entries.size || initial != null) initial = [1,2,0,3].find(i => groups[i].length)
    entries = next
    if (rail.scrollLeft !== scroll) rail.scrollLeft = scroll
    measure()
    if (focused && document.activeElement !== focus) restore(focused.dataset.key,action)
    if (progress.length <= 5) for (const voice of progress)
      play(voice,[{transform:"scaleY(.45)"},{transform:"scaleY(1.12)"},{transform:"none"}],{duration:300,easing:ease})
    if (!moves.length) return

    // Finish all reads before inserting floating copies or animating counters.
    const area = rect(rail)
    const shifts = [...neighbors].map(([card,y]) => [card,y-card.offsetTop])
    const targets = moves.map(move => {
      const {tab,count} = lanes[move.i]
      const target = tabs.hidden ? count : tab
      const end = rect(move.card), toCard = visible(end,area)
      return {move,target,end:toCard ? end : rect(target),toCard}
    })
    const offscreen = targets.find(t => !t.toCard)?.move
    for (const [card,dy] of shifts) if (dy)
      play(card,[{transform:"translateY("+dy+"px)"},{transform:"none"}],{duration:340,easing:ease})
    const pulsed = new Set()
    if (animate) for (const {move,target,end,toCard} of targets) {
      const {start,card,i} = move
      const travel = start && visible(start,area) && end.bottom > 0
      const duration = travel ? Math.min(495,340 + Math.abs(end.left-start.left)*.28) : 0
      if (travel) fly(move,end,toCard,duration,play)
      // Begin the crossfade only as the lifted card reaches its landing point.
      const delay = Math.round(duration*.60)
      if (toCard) play(card,[
        {opacity:0,transform:travel ? "translateY(-6px) scale(1.01)" : "translateY(-12px)"},
        {opacity:1,transform:"translateY(1px)",offset:.65},
        {opacity:1,transform:"none"}
      ],{duration:285,delay,fill:"backwards",easing:ease})
      if (!pulsed.has(target)) {
        pulsed.add(target)
        const tint = i === 3 ? "var(--green)" : "var(--blue)"
        play(target,[{}, {transform:"scale(1.11)",color:tint,offset:.36}, {}],{duration:350,delay,easing:ease})
      }
    }
    const move = offscreen || moves[0], name = stages[move.i].name
    announce(moves.length === 1 ? move.title + " → " + name : moves.length + " tasks moved",
      offscreen && (() => { const item = entries.get(move.key); if (item) jump(item.i,item.card) }), name)
  }
}
