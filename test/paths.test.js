'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { safeName, mediaType, planPaths } = require('../src/lib/paths');
const { makeNode } = require('./helpers');

test('makes names Windows accepts', () => {
  assert.equal(safeName('a:b?.jpg'), 'a_b_.jpg');
  assert.equal(safeName('..'), '_');
  assert.equal(safeName('../../x.jpg'), '.._.._x.jpg');
  assert.equal(safeName('CON.jpg'), '_CON.jpg');
  assert.equal(safeName('trip. '), 'trip');
  assert.equal(safeName(undefined), '_');
  const long = safeName(`${'x'.repeat(400)}.jpg`);
  assert.ok(long.length <= 150 && long.endsWith('.jpg'));
});

test('arranges by date, Amazon folder or flat', () => {
  const node = makeNode('a', 'a.jpg', 'x', { parents: ['f2'] });
  const folders = new Map([
    ['root', { id: 'root', isRoot: true }],
    ['f1', { id: 'f1', name: 'Trips', parents: ['root'] }],
    ['f2', { id: 'f2', name: 'Rome', parents: ['f1'] }],
  ]);
  const plan = (layout) => planPaths([node], { layout, folders })[0].relative;
  assert.equal(plan('date'), path.join('2019', '02', 'a.jpg'));
  assert.equal(plan('folders'), path.join('Trips', 'Rome', 'a.jpg'));
  assert.equal(plan('flat'), 'a.jpg');
});

test('keeps clashing names apart, ignoring case', () => {
  const plan = planPaths([makeNode('1', 'IMG.jpg'), makeNode('2', 'img.JPG')], { layout: 'flat' });
  assert.deepEqual(plan.map((p) => p.relative), ['IMG.jpg', 'img (2).JPG']);
});

test('recognises photos, videos and other files', () => {
  const type = (name, contentType) => mediaType({ name, contentProperties: { contentType } });
  assert.equal(type('a', 'image/heic'), 'photo');
  assert.equal(type('a.nef', 'application/octet-stream'), 'photo');
  assert.equal(type('a.mov', undefined), 'video');
  assert.equal(type('a.pdf', 'application/pdf'), 'other');
});
