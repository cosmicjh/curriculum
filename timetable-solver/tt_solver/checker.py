"""Independent result checker: never imports the CP-SAT engine."""
from collections import Counter, defaultdict
from .calendar import RT, calendar_cells, periods_by_day, first_last_periods, parameter_defaults
from .rules import coupled_section_groups


def chains(length, join_lunch=False):
    rails = [[1,2,3,4,6,7,8], [1,2,3,5,6,7,8]]
    if join_lunch:
        rails.append([1,2,3,4,5,6,7,8])
    return sorted({tuple(rail[i:i+length]) for rail in rails for i in range(len(rail)-length+1)})


def check(model, result, options):
    errors = []
    rules = options.get('rules', {})
    calendar = calendar_cells(options)
    by_day = periods_by_day(calendar)

    def valid_cell(d, p):
        return type(d) in (int, float) and type(p) in (int, float) and (d,p) in calendar

    defaults = parameter_defaults(model, calendar)
    lead = options.get('leadExclusion', defaults['leadExclusion'])
    lead_cells = set(map(tuple, lead['cells']))
    fixed = options.get('fixedPlacements', defaults['fixedPlacements'])
    split = set(options.get('splitSubjects', defaults['splitSubjects']))
    explicit_split = 'splitSubjects' in options
    available = {t:set(map(tuple, cs)) for t,cs in options.get('teacherAvailability', {}).items()} if rules.get('teacherAvailability', True) else {}
    maxima = options.get('dailyMax', defaults['dailyMax'])
    endpoints = first_last_periods(by_day, options.get('firstLastDays', defaults['firstLastDays']))
    join_lunch = not rules.get('lunchBreak', True)
    runs3 = chains(3, join_lunch)
    runs4 = chains(4, join_lunch) if rules.get('maxRun3', True) else []
    def require(ok, message):
        if not ok:
            errors.append(message)
    source = {r.get('rowId', f'{kind}:{i}'): (kind, r) for kind in ('blocks', 'bans') for i, r in enumerate(model[kind])}
    slots = result.get('blockSlots', [])
    lengths = {(r['grade'], r['block']): r['blockLen'] for r in model['blocks']}
    slot_by = defaultdict(list)
    grade_block = Counter()
    seen_slot = set()
    for r in slots:
        try:
            g, bc, si, d, p = (r[k] for k in ('g', 'block', 'slot', 'd', 'p'))
            require((g,bc) in lengths and type(si) is int and 0 <= si < lengths.get((g,bc),0), '未知 블록 슬롯')
            if not valid_cell(d, p):
                errors.append('블록 시간 범위')
                continue
            require((g,bc,si) not in seen_slot, '블록 슬롯 번호 중복')
            seen_slot.add((g,bc,si))
            slot_by[g,bc].append((d,p))
            grade_block[g,d,p] += 1
            if rules.get('blockTimeBan', True):
                require([d,p] not in options.get('blockTimeBan', {}).get(bc, []), '블록 금지 칸')
        except (KeyError, TypeError):
            errors.append('블록 슬롯 형식 오류')
    for key, n in lengths.items():
        cells = slot_by[key]
        require(len(cells) == n and len({d for d,p in cells}) == n, '블록 슬롯 수/하루 1회')
    require(all(v == 1 for v in grade_block.values()), '동일 학년 블록 중복')
    occupancy, section_cells, cls_cells = Counter(), Counter(), Counter()
    coupled_rows = {model['blocks'][i].get('rowId', f'blocks:{i}'): group
                    for group, rows in enumerate(coupled_section_groups(model['blocks'])) for i in rows}
    non_overlap = {}
    coupled_cells = Counter()
    hours, groups, moving = Counter(), defaultdict(list), set()
    for kind, key in (('blocks','SEC_PLACE'), ('bans','BAN_PLACE'), ('bans','UNPLACED')):
        for r in result.get(key, []):
            try:
                original_kind, original = source[r['rowId']]
                require(original_kind == kind, '배당행 종류 불일치')
                require(all(r[k] == original[v] for k,v in [('g','grade'),('sub','subject'),('t','teacher')] + ([('block','block'),('div','div')] if kind == 'blocks' else [('cls','cls')])), '배당행 내용 변조')
                if key == 'UNPLACED':
                    require(False, '미배치 시수 존재')
                    continue
                d,p,g,t = r['d'],r['p'],r['g'],r['t']
                if not valid_cell(d, p):
                    errors.append('수업 시간 범위')
                    continue
                rt = RT[g][p]
                if t in available:
                    require((d,p) in available[t], '교사별 배치 가능 칸')
                if rules.get('subjectNonOverlap', True):
                    for i,group in enumerate(options.get('nonOverlapGroups', [])):
                        if r['sub'] in group['subjects']:
                            cell = (i, g if group['scope'] == 'grade' else 'school', d, p)
                            require(non_overlap.setdefault(cell, r['sub']) == r['sub'], '과목 시간 겹침')
                occupancy[t,d,rt] += 1
                hours[r['rowId']] += 1
                if kind == 'blocks':
                    require((d,p) in slot_by[g,r['block']], '이동수업과 블록 슬롯 불일치')
                    section_cells[g,r['block'],r['div'],r['sub'],d,p] += 1
                    if r['rowId'] in coupled_rows:
                        coupled_cells[coupled_rows[r['rowId']],d,p] += 1
                    moving.add((g,r['sub'],d,p))
                else:
                    cls_cells[g,r['cls'],d,p] += 1
                    art = rules.get('artSplit', True) and original['subject'] in split
                    groups[g,r['cls'],r['sub'],t,art].append((d,p))
                    if rules.get('leadFridayFirst', True) and t in options.get('buja', model['buja']) and r['sub'] not in lead['exceptSubjects']:
                        require((d,p) not in lead_cells, '부장 제외 칸' if 'leadExclusion' in options else '부장 금1')
                    if rules.get('careerFridayFirst', True):
                        for row in fixed:
                            if g == row['grade'] and r['sub'] == row['subject']:
                                require((d,p) in map(tuple, row['cells']), '고정 배치' if 'fixedPlacements' in options else '3학년 진로 금1')
            except (KeyError, TypeError, ValueError):
                errors.append('결과 행 형식/rowId 오류')
    require(all(v == 1 for v in occupancy.values()), '교사 실제 시간 중복')
    require(all(v == 1 for v in section_cells.values()), '동일 (div, 과목) 슬롯 중복')
    require(all(v == 1 for v in coupled_cells.values()), '2+1 결합 분반 시간 중복')
    for rid, (_, row) in source.items():
        require(hours[rid] == row['hours'], '배당행 시수 불일치: ' + rid)
    classes = {(r['grade'],r['cls']) for r in model['bans']}
    classes.update((g,str(c)) for g,n in model.get('classes', {}).items() for c in range(1,n+1))
    for g,cls in classes:
        for d,p in calendar:
            require(cls_cells[g,cls,d,p] + grade_block[g,d,p] == 1, f'학급 {len(calendar)}칸 빈칸/중복')
    gangsa = set(options.get('gangsa', model['gangsa']))
    for (g,cls,sub,t,art), cells in groups.items():
        daily = Counter(d for d,p in cells)
        if art:
            pairs = sum((d,p+1) in cells for d,p in cells if p != 4 and p+1 in by_day[d])
            require(max(daily.values(), default=0) <= 2 and pairs == 1 and (not explicit_split or len(cells) == 3), '지정 과목 2+1 연강' if explicit_split else '미술 2+1 연강')
        elif rules.get('subjectOncePerDay', True) and t not in gangsa:
            allow = sub in options.get('pairAllowList', [])
            require(max(daily.values(), default=0) <= (2 if allow else 1), '하루 과목 횟수')
            if allow:
                require(all(d != e or abs(p-q) >= 3 for i,(d,p) in enumerate(cells) for e,q in cells[i+1:]), '하루 2회 교시 차이 3 이상')
    if rules.get('dependents', True):
        for dep in options.get('dependents', []):
            for g,sub,d,p in moving:
                if sub == dep['subject']:
                    require(not any((g,follow,d,p) in moving for follow in dep['follows']), '종속 과목 중복')
    scores = {}
    for t in model['teachers']:
        actual = {(d,rt) for name,d,rt in occupancy if name == t}
        daily = [sum(day == d for day,rt in actual) for d in range(5)]
        if rules.get('teacherAvailability', True):
            require(all(n is None or n == daily[d] for d,n in enumerate(options.get('teacherDayHours', {}).get(t, ()))),
                    '교사 요일 수업 시간')
        if t in gangsa:
            limit = options.get('gangsaDayCount', {}).get(t,5)
            require(len({d for d,rt in actual}) <= limit, '강사 출근일수 상한')
            continue
        restricted = t in available
        if restricted:
            require(all(daily[d] > 0 for d,p in calendar if (d,p) in available[t]), '배치 가능 요일 수업 없음')
        candidates = {(d,RT[r['grade']][p]) for r in model['blocks']+model['bans'] if r['teacher'] == t for d,p in calendar}
        endpoint_score = 0
        for _,days,rt,(minimum,maximum) in endpoints:
            n = sum((d,rt) in actual for d in days)
            if not restricted and rules.get('firstLastDays', True):
                require(minimum <= n <= maximum, '일반교사 1·7교시 일수')
            if any((d,rt) in candidates for d in days):
                endpoint_score += n-minimum
        for d, maximum in enumerate(maxima):
            if any(day == d for day,rt in candidates):
                require((restricted or not rules.get('dailyMin', True) or options.get('dailyMin', defaults['dailyMin']) <= daily[d]) and
                        (not rules.get('dailyMax', True) or daily[d] <= maximum), '일반교사 요일별 시수')
            if rules.get('lunchBreak', True):
                require(not ((d,4) in actual and (d,5) in actual), '점심 보장')
            require(not any(all((d,rt) in actual for rt in ch) for ch in runs4), '최대 3연강')
        lunches = sum(((d,4) in actual and (d,6) in actual) or ((d,3) in actual and (d,5) in actual) for d in range(5))
        runs = sum(all((d,rt) in actual for rt in ch) for d in range(5) for ch in runs3)
        step = lambda n: 0 if n == 0 else 2**(min(n,5)-1)
        weights = options.get('weights', {})
        value = weights.get('over4',1) * step(sum(n >= 5 for n in daily))
        value += weights.get('firstlast',1)*endpoint_score
        value += weights.get('lunch',1)*step(lunches) + weights.get('run3',1)*step(runs)
        scores[t] = value
    require(scores == result.get('scores'), '불편 점수 재계산 불일치')
    return dict(ok=not errors, status='검증 통과' if not errors else '검증 실패', errors=sorted(set(errors)), scores=scores)
