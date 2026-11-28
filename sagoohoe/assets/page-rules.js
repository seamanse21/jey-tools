/* 회칙 — 장 / 조 / 줄 구조.
 * 버전 스냅샷을 쌓지 않고, 바뀐 줄 옆에 개정 연도와 메모를 적어 한 페이지에서 내역을 본다. */
(function () {
  var h = UI.h;

  function eachLine(R, fn) {
    (R.chapters || []).forEach(function (c) {
      (c.articles || []).forEach(function (a) {
        (a.lines || []).forEach(function (l) { fn(l, a, c); });
      });
    });
  }
  function changed(l) { return !!(l.year || l.note); }
  function lastYear(R) {
    var y = 0;
    eachLine(R, function (l) { if (+l.year > y) y = +l.year; });
    return y;
  }

  window.PAGES = window.PAGES || {};
  window.PAGES.rules = function (view) {
    var R = SG.db.rules;
    R.chapters = R.chapters || [];
    var admin = SG.isAdmin();
    var S = function () { SG.save('rules'); };
    var edit = admin && sessionStorage.getItem('sg.rulesEdit') === '1';
    var onlyChanged = sessionStorage.getItem('sg.rulesOnly') === '1';

    var ly = lastYear(R);
    var nChanged = 0;
    eachLine(R, function (l) { if (changed(l)) nChanged++; });

    /* ── 머리말 ── */
    view.appendChild(h('div.card',
      h('div.spread',
        h('div',
          h('h2', { text: '사구회 회칙' }),
          h('p.small.muted', { style: 'margin:0', text:
            (ly ? '최종 개정 ' + ly + '년 · ' : '') + '개정 표시된 조항 ' + nChanged + '개' })),
        h('div.row',
          !edit ? h('button', {
            class: 'btn sm' + (onlyChanged ? ' pri' : ''),
            text: onlyChanged ? '전체 보기' : '바뀐 조항만',
            onclick: function () {
              sessionStorage.setItem('sg.rulesOnly', onlyChanged ? '0' : '1');
              PAGES._reload();
            }
          }) : null,
          !edit ? h('button.btn.sm', { text: '전문 복사', onclick: function () { UI.copy(fullText()); } }) : null,
          !edit ? h('button.btn.sm', { text: '인쇄', onclick: function () { window.print(); } }) : null,
          admin ? h('button', {
            class: 'btn sm' + (edit ? ' pri' : ''), text: edit ? '편집 끝내기' : '편집',
            onclick: function () {
              sessionStorage.setItem('sg.rulesEdit', edit ? '0' : '1');
              PAGES._reload();
            }
          }) : null
        )
      ),
      edit ? h('p.tiny.muted', { style: 'margin:10px 0 0', text:
        '고친 내용은 바로 저장됩니다. 조항을 바꿀 때는 줄 옆의 "개정 연도"와 "메모"를 같이 적어 두세요. ' +
        '옛 문구를 남겨 두려면 지우지 말고 "지난 내용"에 체크하면 줄이 그어진 채로 보입니다.' }) : null
    ));

    if (!R.chapters.length) {
      view.appendChild(h('div.card', h('div.empty', admin
        ? '회칙이 비어 있습니다. 편집을 눌러 장과 조를 추가하세요.'
        : '아직 등록된 회칙이 없습니다.')));
      if (admin && edit) view.appendChild(addChapterBtn());
      return;
    }

    if (edit) drawEdit(); else drawRead();

    /* ── 보기 ──
       왼쪽에 개정 연도, 가운데 세로줄, 오른쪽에 본문.
       장 → 조 → 줄 순으로 조금씩 들여쓴다. */
    function drawRead() {
      var grid = h('div.rules');
      var shown = 0;

      function row(yearText, cls, node) {
        grid.appendChild(h('div.ry', { text: yearText || '' }));
        grid.appendChild(h('div', { class: 'rc ' + cls }, node));
      }

      R.chapters.forEach(function (c) {
        var pending = [];
        (c.articles || []).forEach(function (a) {
          var lines = (a.lines || []).filter(function (l) { return !onlyChanged || changed(l); });
          if (!lines.length) return;
          pending.push({ art: a, lines: lines });
        });
        if (!pending.length) return;

        row('', 'chap', h('span', { text: c.title || '' }));
        pending.forEach(function (g) {
          row('', 'art', h('span', { text: g.art.title || '' }));
          g.lines.forEach(function (l) {
            shown++;
            var body = h('div',
              h('div', { class: 'rtext' + (l.old ? ' old' : ''), text: l.text || '' }),
              l.note ? h('div.rnote', { text: l.note }) : null);
            row(l.year || '', 'line', body);
          });
        });
      });

      var wrap = h('div.card');
      if (!shown) wrap.appendChild(h('div.empty', '바뀐 조항이 없습니다.'));
      else wrap.appendChild(grid);
      view.appendChild(wrap);
    }

    /* ── 편집 ── */
    function drawEdit() {
      R.chapters.forEach(function (c, ci) {
        var card = h('div.card');
        var titleI = h('input', { value: c.title || '', placeholder: '예: 1장. 총칙',
          style: 'font-weight:700', oninput: function () { c.title = titleI.value; S(); } });
        card.appendChild(h('div.spread',
          h('div', { style: 'flex:1;min-width:200px' }, titleI),
          h('div.row',
            h('button.btn.sm', { text: '↑', disabled: ci === 0, onclick: function () { move(R.chapters, ci, -1); } }),
            h('button.btn.sm', { text: '↓', disabled: ci === R.chapters.length - 1, onclick: function () { move(R.chapters, ci, 1); } }),
            h('button.btn.sm.danger', { text: '장 삭제', onclick: function () {
              UI.confirm('“' + (c.title || '이 장') + '” 을 조항까지 통째로 삭제합니다.', function () {
                R.chapters.splice(ci, 1); S(); PAGES._reload();
              }, '삭제');
            } }))));

        (c.articles || []).forEach(function (a, ai) {
          var box = h('div.item');
          var atI = h('input', { value: a.title || '', placeholder: '예: 제1조 (명칭)',
            style: 'font-weight:700', oninput: function () { a.title = atI.value; S(); } });
          box.appendChild(h('div.spread',
            h('div', { style: 'flex:1;min-width:180px' }, atI),
            h('div.row',
              h('button.btn.sm', { text: '↑', disabled: ai === 0, onclick: function () { move(c.articles, ai, -1); } }),
              h('button.btn.sm', { text: '↓', disabled: ai === c.articles.length - 1, onclick: function () { move(c.articles, ai, 1); } }),
              h('button.btn.sm.danger', { text: '조 삭제', onclick: function () {
                UI.confirm('“' + (a.title || '이 조') + '” 을 삭제합니다.', function () {
                  c.articles.splice(ai, 1); S(); PAGES._reload();
                }, '삭제');
              } }))));

          (a.lines || []).forEach(function (l, li) {
            var textT = h('textarea', { style: 'min-height:58px', value: l.text || '',
              placeholder: '조항 내용', oninput: function () { l.text = textT.value; S(); } });
            var yearI = h('input', { type: 'number', value: l.year || '', placeholder: '예: 2024',
              oninput: function () { l.year = yearI.value; S(); } });
            var noteI = h('input', { value: l.note || '', placeholder: '왜 바꿨는지, 이전 내용 등',
              oninput: function () { l.note = noteI.value; S(); } });
            var oldC = h('input', { type: 'checkbox', checked: !!l.old,
              onchange: function () { l.old = oldC.checked; S(); } });
            box.appendChild(h('div.lineedit',
              h('div', UI.field('내용', textT)),
              h('div.grid',
                UI.field('개정 연도', yearI),
                UI.field('메모', noteI),
                h('label.row.small', oldC, ' 지난 내용 (줄 그어 표시)'),
                h('div.row',
                  h('button.btn.sm', { text: '↑', disabled: li === 0, onclick: function () { move(a.lines, li, -1); } }),
                  h('button.btn.sm', { text: '↓', disabled: li === a.lines.length - 1, onclick: function () { move(a.lines, li, 1); } }),
                  h('button.btn.sm.danger', { text: '줄 삭제', onclick: function () {
                    a.lines.splice(li, 1); S(); PAGES._reload();
                  } })))
            ));
          });

          box.appendChild(h('button.btn.sm', { text: '+ 줄 추가', style: 'margin-top:8px', onclick: function () {
            a.lines = a.lines || [];
            a.lines.push({ id: SG.uid('ln'), text: '', year: '', note: '', old: false });
            S(); PAGES._reload();
          } }));
          card.appendChild(box);
        });

        card.appendChild(h('button.btn.sm', { text: '+ 조 추가', onclick: function () {
          c.articles = c.articles || [];
          c.articles.push({ id: SG.uid('ar'), title: '제' + (countArticles() + 1) + '조 ()', lines: [] });
          S(); PAGES._reload();
        } }));
        view.appendChild(card);
      });
      view.appendChild(addChapterBtn());
    }

    function addChapterBtn() {
      return h('button.btn', { text: '+ 장 추가', onclick: function () {
        R.chapters.push({ id: SG.uid('ch'), title: (R.chapters.length + 1) + '장. ', articles: [] });
        S(); PAGES._reload();
      } });
    }
    function countArticles() {
      var n = 0;
      R.chapters.forEach(function (c) { n += (c.articles || []).length; });
      return n;
    }
    function move(arr, i, d) {
      var t = arr[i]; arr[i] = arr[i + d]; arr[i + d] = t;
      S(); PAGES._reload();
    }

    function fullText() {
      var out = ['사구회 회칙'];
      if (ly) out.push('(최종 개정 ' + ly + '년)');
      out.push('');
      R.chapters.forEach(function (c) {
        out.push('■ ' + (c.title || ''));
        (c.articles || []).forEach(function (a) {
          out.push('  ' + (a.title || ''));
          (a.lines || []).forEach(function (l) {
            var mark = [];
            if (l.year) mark.push(l.year + ' 개정');
            if (l.old) mark.push('지난 내용');
            if (l.note) mark.push(l.note);
            out.push('   ' + (l.old ? '(폐지) ' : '') + (l.text || '') + (mark.length ? '  [' + mark.join(' · ') + ']' : ''));
          });
          out.push('');
        });
      });
      return out.join('\n');
    }
  };
})();
