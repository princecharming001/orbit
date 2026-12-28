"""
The small stars beside each feature on the pay step (src/components/onboarding/mini-stars), made in Blender from the big
star's own strands, ball and colours (star/strands.ts): fewer and thicker threads, one colour a star, so they stay clear
at 32 pixels. Three orbits stand a third of a turn apart, so a third of a turn is a whole loop. Needs Python packages
`bpy`, `numpy` and `pillow`; one star takes about half a minute:

    python scripts/mini-stars.py            all five
    python scripts/mini-stars.py blue red   only these
    python scripts/mini-stars.py --large    twice the size, for the Account page (star-blue-large.webp and so on)
"""
import base64, math, os, random, re, sys, tempfile

import bpy
import numpy as np
from mathutils import Matrix
from PIL import Image, ImageEnhance

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../src/components/onboarding')
STARS = ['blue', 'red', 'gold', 'purple', 'green']  # in the order of the colours in strands.ts
LARGE = '--large' in sys.argv
FRAMES, RENDER, SIZE, FRAME_MS = 60, 200 if LARGE else 96, 160 if LARGE else 78, 50
BALL = 1.2


def table(source, name):
    b = source[source.index('export const ' + name):]
    count, width = (int(re.search(k + r': (\d+)', b)[1]) for k in ('count', 'width'))
    lo, hi = (np.array([float(x) for x in re.search(k + r': \[(.*?)\]', b, re.S)[1].split(',') if x.strip()]) for k in ('lo', 'hi'))
    raw = np.frombuffer(base64.b64decode(re.search(r"data:\s*'([^']+)'", b)[1]), '<u2').reshape(count, width)
    return lo + (hi - lo) * raw / 65535


def rz(a):
    return np.array([[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]])


def rx(a):
    return np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])


def flat(rgb):
    """A flat colour, a little nearer the white page the further it is."""
    m = bpy.data.materials.new('flat')
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    n.clear()
    out, emit, cam = (n.new('ShaderNode' + k) for k in ('OutputMaterial', 'Emission', 'CameraData'))
    far, mix = n.new('ShaderNodeMapRange'), n.new('ShaderNodeMixRGB')
    far.inputs['From Min'].default_value, far.inputs['From Max'].default_value = 15, 20
    far.inputs['To Max'].default_value = 0.24
    mix.inputs[1].default_value, mix.inputs[2].default_value = (*rgb, 1), (1, 1, 1, 1)
    l.new(cam.outputs['View Z Depth'], far.inputs['Value'])
    l.new(far.outputs['Result'], mix.inputs[0])
    l.new(mix.outputs[0], emit.inputs[0])
    l.new(emit.outputs[0], out.inputs[0])
    return m


def star(color, strands, threads, folder):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    root = bpy.data.objects.new('root', None)
    scene.collection.objects.link(root)

    def thread(points, radius, material):
        c = bpy.data.curves.new('thread', 'CURVE')
        c.dimensions, c.bevel_depth, c.bevel_resolution = '3D', radius, 1
        s = c.splines.new('POLY')
        s.points.add(len(points) - 1)
        s.points.foreach_set('co', np.c_[points, np.ones(len(points))].ravel())
        s.use_cyclic_u = True
        c.materials.append(material)
        o = bpy.data.objects.new('thread', c)
        o.parent = root
        scene.collection.objects.link(o)

    rng = random.Random(7)
    t = np.linspace(0, 2 * math.pi, 120, endpoint=False)
    mine = strands[np.round(strands[:, 31]) == color]
    mine = mine[np.argsort(mine[:, 28:31].sum(1))][np.linspace(4, len(mine) - 5, 9).astype(int)]
    for a in mine:
        w = 1 + 1.5 * a[16] * np.sin(round(a[18]) * t + a[20]) + 1.5 * a[17] * np.sin((round(a[18]) + 2) * t + a[21])
        points = np.c_[
            a[2] * w * np.cos(t) + (a[4] - 0.6) * 0.25,
            0.98 * a[3] * w * np.sin(t) + a[5] * 0.4,
            a[19] * a[2] * 0.45 * np.sin(2 * t + a[22]),
        ]
        lean, spin = math.radians(64 + rng.uniform(-5, 5)), math.radians(rng.uniform(-6, 6))
        material = flat(a[28:31])
        for k in range(3):
            thread(points @ (rz(2 * math.pi * k / 3) @ rz(spin) @ rx(lean)).T, 0.056, material)
    for a in threads[np.linspace(0, len(threads) - 1, 26).astype(int)]:
        points = (np.outer(np.cos(t[::2]), a[:3]) + np.outer(np.sin(t[::2]), a[4:7])) * a[3] * BALL
        material = flat(a[8:11])
        for k in range(3):
            thread(points @ rz(2 * math.pi * k / 3).T, 0.05, material)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=BALL * 0.93, segments=32, ring_count=16)
    bpy.context.object.data.materials.append(flat((0.88, 0.6, 0.24)))

    lens = bpy.data.cameras.new('camera')
    lens.type, lens.ortho_scale = 'ORTHO', 6.75
    camera = bpy.data.objects.new('camera', lens)
    camera.location = (0, 0, 17.5)
    scene.collection.objects.link(camera)
    scene.camera = camera
    r = scene.render
    r.engine, scene.cycles.device, scene.cycles.samples = 'CYCLES', 'CPU', 24
    scene.cycles.use_denoising, scene.cycles.max_bounces, r.film_transparent = False, 1, True
    r.resolution_x = r.resolution_y = RENDER
    r.image_settings.file_format, r.image_settings.color_mode = 'PNG', 'RGBA'
    scene.view_settings.view_transform = 'Standard'
    base = Matrix.Rotation(math.radians(-24), 4, 'Z') @ Matrix.Rotation(math.radians(-13), 4, 'X')
    pictures = []
    for f in range(FRAMES):
        root.matrix_world = base @ Matrix.Rotation(2 * math.pi / 3 * f / FRAMES, 4, 'Z')
        r.filepath = os.path.join(folder, f'{color}-{f:03d}.png')
        bpy.ops.render.render(write_still=True)
        p = Image.open(r.filepath).convert('RGBA').resize((SIZE, SIZE), Image.LANCZOS)
        pictures.append(ImageEnhance.Contrast(ImageEnhance.Color(p).enhance(1.35)).enhance(1.06))
    return pictures


if __name__ == '__main__':
    source = open(os.path.join(HERE, 'star/strands.ts')).read()
    strands, threads = table(source, 'STRANDS'), table(source, 'BALL')
    for name in [a for a in sys.argv[1:] if a != '--large'] or STARS:
        color = STARS.index(name)
        with tempfile.TemporaryDirectory() as folder:
            loop = star(color, strands, threads, folder)
        first = color * 23 % FRAMES  # each one starts elsewhere in its turn
        loop = loop[first:] + loop[:first]
        to = os.path.join(HERE, f'mini-stars/star-{name}' + ('-large' if LARGE else ''))
        loop[0].save(to + '.webp', save_all=True, append_images=loop[1:], duration=FRAME_MS, loop=0, quality=34,
                     alpha_quality=45, method=6, minimize_size=True)
        loop[0].save(to + '-still.webp', quality=85, method=6)
        print(name, os.path.getsize(to + '.webp'))
