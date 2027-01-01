import test from 'node:test'
import assert from 'node:assert/strict'
import {Group,Mesh,MeshStandardMaterial,PerspectiveCamera,Scene} from 'three'
import {setSkinDetails,skinPrograms} from '../../src/studio/skin-programs.js'
import {qualityPipeline} from '../../src/studio/quality-pipeline.js'
import {qualitySet} from '../../src/studio/quality.js'

test('skin only changes programs when a hand or foot layer is added or removed',()=>{
  const m=new MeshStandardMaterial(),d=m.defines
  d.STUDIO_PREVIEW=1
  for(const [feet,hands] of [[false,false],[false,true],[true,true],[true,false],[false,false]]){
    const version=m.version
    setSkinDetails(m,feet?{}:null,hands?{}:null)
    assert.equal(m.version,version+1)
    assert.equal(d.SKIP_FOOT_DETAIL,!feet)
    assert.equal(d.SKIP_HAND_DETAIL,!hands)
    assert.equal(d.STUDIO_PREVIEW,1)
    setSkinDetails(m,feet?{left:{}}:null,hands?{right:{}}:null)
    assert.equal(m.version,version+1)
  }
})

const parallel='KHR_parallel_shader_compile'
function fakeRenderer(){
  const gl={getSupportedExtensions:()=>[parallel],getExtension:name=>name===parallel?{}:null,isContextLost:()=>false}
  return {extensions:{has:name=>!!gl.getExtension(name)},getContext:()=>gl}
}

function harness(){
  const renderer=fakeRenderer()
  const programs=[],draws=[]
  const material=new MeshStandardMaterial()
  const skin=skinPrograms(renderer,first=>{
    assert.equal(first,programs.length===0)
    const program={linked:false,isReady(){return this.linked}}
    programs.push(program)
    return [program]
  },()=>draws.push(material.version))
  return {material,skin,programs,draws}
}

test('resize and texture refresh wait for the same program and draw the latest edit once',async()=>{
  const {material,skin,programs,draws}=harness()
  skin.defer(material)
  const first=skin.ready
  assert.ok(first)
  assert.ok(skin.defer(material))
  assert.equal(skin.ready,first)
  assert.equal(programs.length,1)
  material.needsUpdate=true
  skin.defer(material)
  programs[1].linked=true
  await Promise.all([first,skin.ready])
  assert.deepEqual(draws,[1])
  assert.equal(skin.defer(material),false)
  assert.equal(programs.length,2)
})

test('switching to clay or closing a stage discards outstanding redraws',async()=>{
  const {material,skin,programs,draws}=harness()
  skin.defer(material)
  const first=skin.ready
  assert.ok(!skin.defer(null))
  skin.defer(material)
  const next=skin.ready
  skin.cancel()
  for(const p of programs)p.linked=true
  await Promise.all([first,next])
  assert.deepEqual(draws,[])
})

test('new reflections supersede pending lighting and context loss cancels the redraw',async()=>{
  const {material,skin,programs,draws}=harness()
  const map={}
  skin.defer(material,null)
  const old=skin.ready
  skin.defer(material,map)
  const next=skin.ready
  assert.notEqual(old,next)
  assert.ok(skin.defer(material,map))
  assert.equal(programs.length,2)
  skin.cancel()
  programs.forEach(p=>p.linked=true)
  await Promise.all([old,next])
  assert.deepEqual(draws,[])
  assert.ok(skin.defer(material,map))
  programs[2].linked=true
  await skin.ready
  assert.deepEqual(draws,[0])
})

test('without parallel linking or on a cache hit rendering stays synchronous',()=>{
  const renderer=fakeRenderer(),gl=renderer.getContext()
  gl.getSupportedExtensions=()=>[]
  assert.equal(skinPrograms(renderer,assert.fail,assert.fail),undefined)
  gl.getSupportedExtensions=()=>[parallel]
  const skin=skinPrograms(renderer,()=>[{isReady:()=>true}],assert.fail)
  assert.ok(!skin.defer(new MeshStandardMaterial()))
  assert.equal(skin.ready,undefined)
  gl.getExtension=()=>null
  const blocked=skinPrograms(renderer,()=>[{isReady:assert.fail}],assert.fail)
  assert.ok(!blocked.defer(new MeshStandardMaterial()))
  assert.equal(blocked.ready,undefined)
})

test('initial shadow and skin link before enabling parallel queries, scoped to one update',()=>{
  const renderer=fakeRenderer(),other=fakeRenderer(),{extensions}=renderer,{has}=extensions
  const calls=[]
  renderer.getContext().getExtension=name=>{calls.push(name);return {}}
  const skin=skinPrograms(renderer,()=>{
    assert.equal(extensions.has(parallel),true)
    calls.push('link')
    return [{isReady(){calls.push('poll');return true}}]
  },assert.fail)
  skin.initial(()=>{
    assert.equal(other.extensions.has(parallel),true)
    assert.equal(extensions.has('EXT_color_buffer_float'),true)
    assert.equal(extensions.has(parallel),true)
    skin.defer(new MeshStandardMaterial())
  })
  assert.deepEqual(calls,['EXT_color_buffer_float','link',parallel,'poll'])
  assert.equal(extensions.has,has)
  assert.throws(()=>skin.initial(()=>{throw Error('shadow failed')}),/shadow failed/)
  assert.equal(extensions.has,has)
})

test('a slow secondary program delays the first draw even when the skin is cached',async()=>{
  const renderer=fakeRenderer()
  let ready=false,draws=0
  const skin=skinPrograms(renderer,()=>[{isReady:()=>true},{isReady:()=>ready}],()=>draws++)
  assert.ok(skin.defer(new MeshStandardMaterial()))
  assert.equal(draws,0)
  ready=true
  await skin.ready
  assert.equal(draws,1)
  assert.equal(skin.ready,undefined)
})

test('a failed precompile falls through to drawing without retrying every frame',t=>{
  const warn=t.mock.method(console,'warn',()=>{})
  const material=new MeshStandardMaterial()
  const skin=skinPrograms(fakeRenderer(),()=>{throw Error('driver error')},assert.fail)
  assert.ok(!skin.defer(material))
  assert.ok(!skin.defer(material))
  assert.equal(skin.ready,undefined)
  assert.equal(warn.mock.callCount(),1)
})

test('initial compile borrows only visible meshes and restores the active target on failure',t=>{
  const scene=new Scene(),camera=new PerspectiveCamera(),body=new Mesh(),hidden=new Group()
  const outfit=new Mesh(undefined,[new MeshStandardMaterial(),new MeshStandardMaterial()])
  const accessory=new Mesh(),otherLayer=new Mesh()
  hidden.visible=accessory.visible=false
  hidden.add(new Mesh())
  body.add(accessory)
  otherLayer.layers.set(1)
  scene.add(body,hidden,outfit,otherLayer)
  let target=null,linear=false
  const renderer={
    extensions:{has:()=>false},getPixelRatio:()=>1,getContext:()=>({getExtension:()=>null}),
    shadowMap:{enabled:true},getRenderTarget:()=>target,setRenderTarget:value=>{target=value},
    properties:{get:m=>({currentProgram:m.uuid})},
    compile(batch,view,lights){
      assert.equal(view,camera)
      assert.equal(lights,scene)
      linear=!!target
      const materials=new Set()
      batch.traverse(node=>{if(node.isMesh)for(const m of [node.material].flat())materials.add(m)})
      return materials
    }
  }
  const cancel=globalThis.cancelAnimationFrame
  globalThis.cancelAnimationFrame=()=>{}
  const pipeline=qualityPipeline(renderer)
  t.after(()=>{
    pipeline.dispose()
    if(cancel===undefined)delete globalThis.cancelAnimationFrame
    else globalThis.cancelAnimationFrame=cancel
  })
  const compile=first=>pipeline.compileSkin(body,camera,scene,first)
  assert.deepEqual(compile(true),[body.material.uuid,...outfit.material.map(m=>m.uuid)])
  assert.equal(linear,false)
  assert.equal(body.parent,scene)
  assert.equal(accessory.parent,body)
  assert.equal(outfit.parent,scene)
  pipeline.apply({quality:qualitySet('High')})
  assert.deepEqual(compile(false),[body.material.uuid])
  assert.equal(linear,true)
  assert.equal(target,null)
  renderer.compile=()=>{throw Error('compile failed')}
  assert.throws(()=>compile(true),/compile failed/)
  assert.equal(target,null)
})
