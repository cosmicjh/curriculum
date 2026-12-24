from collections import defaultdict
from ortools.sat.python import cp_model
from .validation import score_bounds
from .rules import coupled_section_groups
from . import hints

from .calendar import RT, DAILY_MAX, FIRST_LAST, calendar_cells, periods_by_day, real_periods, first_last_periods, parameter_defaults


def _chains(length, join_lunch):
    adjacent = {(1,2),(2,3),(3,4),(3,5),(4,6),(5,6),(6,7),(7,8)}
    if join_lunch:
        adjacent.add((4,5))
    result = []

    def extend(path):
        if len(path) == length:
            result.append(path)
            return
        for nxt in range(path[-1]+1, 9):
            if (path[-1], nxt) in adjacent:
                extend((*path, nxt))

    for start in range(1, 9):
        extend((start,))
    return result


def build(m, pair_allow, gangsa_days, block_time_ban=None, dependents=None, daily_min=True, *, rules=None, options=None):
    options = options or {}
    rules = options.get('rules', {}) if rules is None else rules
    cells = calendar_cells(options)
    by_day = periods_by_day(cells)
    real_by_day = {d:real_periods(ps) for d,ps in by_day.items()}
    defaults = parameter_defaults(m, cells)
    lead = options.get('leadExclusion', defaults['leadExclusion'])
    fixed = options.get('fixedPlacements', defaults['fixedPlacements'])
    split = set(options.get('splitSubjects', defaults['splitSubjects']))
    available = {t:set(map(tuple, cs)) for t,cs in options.get('teacherAvailability', {}).items()} if rules.get('teacherAvailability', True) else {}
    pa=set(pair_allow or []); gd_lim=gangsa_days or {}
    block_time_ban = (block_time_ban or {}) if rules.get('blockTimeBan', True) else {}
    dependents = (dependents or []) if rules.get('dependents', True) else []
    buja=set(m['buja']); gangsa=set(m['gangsa'])
    cm=cp_model.CpModel()
    blocks=defaultdict(lambda:{'len':0}); sec=[]
    if m['blocks'] and not all(('div' in b) for b in m['blocks']):
        raise ValueError(
            "이 모델 파일에는 분반 세부코드(div)가 없습니다. 이전 버전 웹 도구로 내보낸 파일입니다.\n"
            "→ 최신 웹 도구(시간표검증기_통합.html)에서 교과배당표를 다시 올리고 '⬇ 코랩 솔버용 모델 내보내기'로\n"
            "  새 .json 파일을 받아 셀 ②에 업로드한 뒤 다시 실행해 주세요. (옛 파일로는 정확한 배치가 불가능합니다)")
    for b in m['blocks']:
        k=(b['grade'],b['block']); blocks[k]['len']=b['blockLen']
        sec.append((b['grade'],b['block'],b['div'],b['subject'],b['teacher'],b['hours']))
    slot={}
    for (g,bc),info in blocks.items():
        sv=[]
        for si in range(info['len']):
            v={(d,p):cm.NewBoolVar(f's{g}{bc}{si}_{d}_{p}') for (d,p) in cells}
            cm.Add(sum(v.values())==1); slot[(g,bc,si)]=v; sv.append(v)
        # 같은 블록의 슬롯들은 서로 다른 요일에 (한 블록=하루 1칸; 같은 반을 하루 두 번 금지)
        for d in range(5):
            day_vars=[sv[si][(d,p)] for si in range(info['len']) for p in by_day[d]]
            if len(day_vars)>1: cm.Add(sum(day_vars)<=1)
        # 블록 배치 금지 칸 (예: 3C·3G를 금요일 6·7교시 금지)
        for (bd,bp) in block_time_ban.get(bc, []):
            for si in range(info['len']):
                if (bd,bp) in slot[(g,bc,si)]:
                    cm.Add(slot[(g,bc,si)][(bd,bp)]==0)
    bycell=defaultdict(list)
    for (g,bc),info in blocks.items():
        for si in range(info['len']):
            for (d,p),var in slot[(g,bc,si)].items(): bycell[(g,d,p)].append(var)
    for k,vs in bycell.items():
        if len(vs)>1: cm.Add(sum(vs)<=1)
    secs_b=defaultdict(list)
    for idx,(g,bc,div,sub,t,h) in enumerate(sec): secs_b[(g,bc)].append((idx,div,sub,t,h))
    y={}; place=defaultdict(list); subj_place=defaultdict(list)
    for (g,bc),info in blocks.items():
        L=info['len']
        for (idx,div,sub,t,h) in secs_b[(g,bc)]:
            ys=[cm.NewBoolVar(f'y{idx}_{si}') for si in range(L)]
            for si in range(L): y[(idx,si)]=ys[si]
            cm.Add(sum(ys)==h)
        byds=defaultdict(list)
        for (idx,div,sub,t,h) in secs_b[(g,bc)]: byds[(div,sub)].append(idx)
        for (div,sub),idxs in byds.items():
            for si in range(L):
                xs=[y[(i,si)] for i in idxs]
                if len(xs)>1: cm.Add(sum(xs)<=1)
        for (idx,div,sub,t,h) in secs_b[(g,bc)]:
            for si in range(L):
                for (d,p),sv in slot[(g,bc,si)].items():
                    pl=cm.NewBoolVar(f'pb{idx}_{si}_{d}_{p}')
                    cm.AddMultiplicationEquality(pl,[y[(idx,si)],sv])
                    if t in available and (d,p) not in available[t]:
                        cm.Add(pl==0)
                    place[(t,d,RT[g][p])].append(pl)
                    subj_place[(g,sub,d,p)].append(pl)   # 학년·과목·칸별 배치 지표(종속과목 제약용)
    for rows in coupled_section_groups(m['blocks']):
        for si in range(m['blocks'][rows[0]]['blockLen']):
            cm.Add(sum(y[i,si] for i in rows) <= 1)
    # ── 종속 과목(dependents): 주과목은 follows 과목군과 같은 시간에 겹치면 안 됨 ──
    #   예: 스포츠과학(주과목)은 음악감상과비평·미술감상과비평(follows) 중 무엇을 듣던 학생이든
    #   나중에 함께 듣는 과목이라, "스포츠과학 시간"과 "음감비 또는 미감비 시간"은 겹치면 안 된다.
    #   (반대로 음감비·미감비끼리는 같은 시간에 있는 게 정상 — 학생이 그 중 하나를 선택하는 병렬 구조)
    for dep in dependents:
        main_sub=dep.get('subject'); follows=list(dep.get('follows') or [])
        if not main_sub or not follows: continue
        all_subs=[main_sub]+follows
        grades_involved=set(g for (g,bc) in blocks for (idx,div,sub,t,h) in secs_b[(g,bc)] if sub in all_subs)
        for g in grades_involved:
            for (d,p) in cells:
                main_vs=subj_place.get((g,main_sub,d,p))
                follow_vs=[v for sub in follows for v in subj_place.get((g,sub,d,p),[])]
                if not main_vs or not follow_vs: continue
                main_ind=cm.NewBoolVar(f'depM_{g}_{main_sub}_{d}_{p}'); cm.AddMaxEquality(main_ind,main_vs)
                follow_ind=cm.NewBoolVar(f'depF_{g}_{main_sub}_{d}_{p}'); cm.AddMaxEquality(follow_ind,follow_vs)
                cm.Add(main_ind+follow_ind<=1)
    ban_unit={}
    for i,l in enumerate(m['bans']):
        g=l['grade']; units=[]
        for h in range(l['hours']):
            v={(d,p):cm.NewBoolVar(f'u{i}_{h}_{d}_{p}') for (d,p) in cells}
            placed=cm.NewBoolVar(f'pp{i}_{h}')
            cm.Add(sum(v.values())==placed); units.append({'cells':v,'placed':placed})
        ban_unit[i]={'units':units,'g':g,'cls':l['cls'],'sub':l['subject'],'t':l['teacher'],'art':l['subject'] in split}
    if rules.get('subjectNonOverlap', True) and options.get('nonOverlapGroups'):
        for bu in ban_unit.values():
            for unit in bu['units']:
                for (d,p),var in unit['cells'].items():
                    subj_place[bu['g'],bu['sub'],d,p].append(var)
        all_grades = ('1', '2', '3')
        for i,group in enumerate(options['nonOverlapGroups']):
            for area in (all_grades if group['scope'] == 'grade' else ['school']):
                grades = all_grades if area == 'school' else [area]
                for d,p in cells:
                    sets = [[v for g in grades for v in subj_place.get((g,s,d,p), ())]
                            for s in group['subjects']]
                    sets = [vs for vs in sets if vs]
                    if len(sets) < 2:
                        continue
                    active = []
                    for j,vs in enumerate(sets):
                        v = cm.NewBoolVar(f'nonOverlap_{i}_{area}_{d}_{p}_{j}')
                        cm.AddMaxEquality(v, vs)
                        active.append(v)
                    cm.Add(sum(active) <= 1)
    occ=defaultdict(list)
    for k,vs in place.items(): occ[k].extend(vs)
    for i,bu in ban_unit.items():
        for u in bu['units']:
            for (d,p),var in u['cells'].items(): occ[(bu['t'],d,RT[bu['g']][p])].append(var)
    for k,vs in occ.items():
        if len(vs)>1: cm.Add(sum(vs)<=1)
    # ── 학급 빈칸 없음(전 학년 반별고정): 각 (학년,반,요일,교시) 칸은 정확히 1개 활동 ──
    #    (반수업 1과목 또는 그 학년 블록 1개). 빈칸·중복 금지. 한 반의 반수업+블록 = 31.
    cls_units=defaultdict(list)
    for i,bu in ban_unit.items():
        for u in bu['units']: cls_units[(bu['g'],bu['cls'])].append(u)
    block_at=defaultdict(list)
    for (g,bc),info in blocks.items():
        for si in range(info['len']):
            for (d,p),var in slot[(g,bc,si)].items(): block_at[(g,d,p)].append(var)
    for (g,cls),units in cls_units.items():
        for (d,p) in cells:
            ban_here=[u['cells'][(d,p)] for u in units if (d,p) in u['cells']]
            blk_here=block_at.get((g,d,p),[])
            terms=ban_here+blk_here
            if terms: cm.Add(sum(terms)==1)
    if rules.get('leadFridayFirst', True):
        for bu in ban_unit.values():
            if bu['t'] in buja and bu['sub'] not in lead['exceptSubjects']:
                for u in bu['units']:
                    for d,p in lead['cells']:
                        cm.Add(u['cells'][d,p]==0)
    if rules.get('careerFridayFirst', True):
        for bu in ban_unit.values():
            for row in fixed:
                if bu['g'] == row['grade'] and bu['sub'] == row['subject']:
                    for u in bu['units']:
                        cm.Add(sum(u['cells'][d,p] for d,p in row['cells'])==1)
    for bu in ban_unit.values():
        if bu['t'] in available:
            for u in bu['units']:
                for cell, var in u['cells'].items():
                    if cell not in available[bu['t']]:
                        cm.Add(var==0)
    grp=defaultdict(list)
    art_grp=defaultdict(list)   # 미술(연강) 그룹은 별도 처리
    for i,bu in ban_unit.items():
        key=(bu['g'],bu['cls'],bu['sub'],bu['t'])
        if bu.get('art') and rules.get('artSplit', True): art_grp[key].append(i)
        elif rules.get('subjectOncePerDay', True): grp[key].append(i)
    for gkey,idxs in grp.items():
        g,cls,sub,t=gkey; allow=sub in pa
        if t in gangsa: continue   # 강사는 조건2(같은과목 하루1회) 면제
        for d in range(5):
            dv=[]
            for i in idxs:
                for u in ban_unit[i]['units']:
                    for p in by_day[d]: dv.append((p,u['cells'][(d,p)]))
            if not allow: cm.Add(sum(v for _,v in dv)<=1)
            else:
                cm.Add(sum(v for _,v in dv)<=2)
                for a in range(len(dv)):
                    for b2 in range(a+1,len(dv)):
                        if abs(dv[a][0]-dv[b2][0])<3: cm.Add(dv[a][1]+dv[b2][1]<=1)
    # ── 미술 연강: 같은 학급 미술 3시간 = 2시간 연속(같은 날 인접 2교시) + 1시간 따로(다른 날) ──
    # 연강 인접쌍(교시 기준, 점심 안 끼움): 위에서 계산한 패턴
    def art_pairs(d):
        ps=by_day[d]
        return [(ps[k],ps[k+1]) for k in range(len(ps)-1) if ps[k+1]-ps[k]==1 and not (ps[k]==4 and ps[k+1]==5)]
    for gkey,idxs in art_grp.items():
        g,cls,sub,t=gkey
        # 이 학급 미술의 모든 시간 유닛(보통 3개) 셀 변수
        units=[u for i in idxs for u in ban_unit[i]['units']]
        # (1) 하루 최대 2시간 (3시간을 한 날에 몰지 않음)
        for d in range(5):
            day_cells=[u['cells'][(d,p)] for u in units for p in by_day[d]]
            cm.Add(sum(day_cells)<=2)
        # (2) 연강쌍 변수: 각 (요일,인접교시쌍)에 '미술 2칸 연속' 여부. 정확히 1개 존재.
        pair_vars=[]
        for d in range(5):
            for (p1,p2) in art_pairs(d):
                c1=[u['cells'][(d,p1)] for u in units]; c2=[u['cells'][(d,p2)] for u in units]
                # 이 쌍에 미술이 두 칸(p1,p2) 모두 있는가
                a1=cm.NewBoolVar(f'art_{g}{cls}_{d}_{p1}a'); cm.AddMaxEquality(a1,c1)
                a2=cm.NewBoolVar(f'art_{g}{cls}_{d}_{p1}b'); cm.AddMaxEquality(a2,c2)
                pr=cm.NewBoolVar(f'artpair_{g}{cls}_{d}_{p1}')
                cm.AddBoolAnd([a1,a2]).OnlyEnforceIf(pr)
                cm.AddBoolOr([a1.Not(),a2.Not()]).OnlyEnforceIf(pr.Not())
                pair_vars.append((d,p1,p2,pr))
        # 정확히 한 곳에서 연강(2연강) 발생
        cm.Add(sum(pr for _,_,_,pr in pair_vars)==1)
        # (3) 연강이 일어난 날에는 미술이 정확히 2시간(그 쌍), 다른 어떤 날에 1시간(단독)
        #     → 각 날의 미술 시간 수: 연강날=2, 단독날=1, 그 외=0. 이미 하루<=2 이므로
        #       "연강 발생 날 = 2시간" 과 "단독은 다른 날"을 보장하기 위해:
        #       연강쌍 pr=1인 날 d*에서, 그 날 미술 합==2 (단독이 같은 날 끼지 않게)
        for (d,p1,p2,pr) in pair_vars:
            day_cells=[u['cells'][(d,p)] for u in units for p in by_day[d]]
            cm.Add(sum(day_cells)==2).OnlyEnforceIf(pr)   # 연강 날은 딱 2시간
    for t,N in gd_lim.items():
        if t not in gangsa: continue
        dus=[]
        for d in range(5):
            du=cm.NewBoolVar(f'gd{t}{d}'); tv=[]
            for i,bu in ban_unit.items():
                if bu['t']==t:
                    for u in bu['units']:
                        for p in by_day[d]: tv.append(u['cells'][(d,p)])
            for kk,vs in place.items():
                if kk[0]==t and kk[1]==d: tv.extend(vs)
            if tv:
                for v in tv: cm.Add(du>=v)
                cm.Add(du<=sum(tv))
            dus.append(du)
        cm.Add(sum(dus)<=int(N))

    # ===== 추가 하드 제약 (교사별 점유 occ_t[(t,d,rt)] 구성) =====
    # 블록 점유: place[(t,d,rt)] (이미 실시간 키). 반수업: 각 유닛의 (d,p)→rt.
    occ_raw=defaultdict(list)
    for kk,vs in place.items(): occ_raw[kk].extend(vs)   # (t,d,rt)
    for i,bu in ban_unit.items():
        g=bu['g']; t=bu['t']
        for u in bu['units']:
            for (d,p),var in u['cells'].items(): occ_raw[(t,d,RT[g][p])].append(var)
    # occ_t[(t,d,rt)] = 그 시간에 수업하는가 (불리언)
    occ_t={}
    for (t,d,rt),vs in occ_raw.items():
        if not vs: continue
        b=cm.NewBoolVar(f'oc_{t}_{d}_{rt}'); cm.AddMaxEquality(b,vs); occ_t[(t,d,rt)]=b
    if rules.get('teacherAvailability', True):
        day_hours = options.get('teacherDayHours', {})
        for t in m['teachers']:
            for d,n in enumerate(day_hours.get(t, ())):
                if n is not None:
                    daily = [occ_t[t,d,rt] for rt in real_by_day[d] if (t,d,rt) in occ_t]
                    if daily or n != 0:
                        cm.Add(sum(daily) == n)
    # 점심 보장: 같은 날 4교시(1·2학년=rt4)와 4교시(3학년=rt5)를 동시에 맡으면 식사 불가 → 금지 (강사 제외)
    for t in m['teachers']:
        if t in gangsa or not rules.get('lunchBreak', True): continue
        for d in range(5):
            a=occ_t.get((t,d,4)); b=occ_t.get((t,d,5))
            if a is not None and b is not None:
                cm.Add(a + b <= 1)
    # 학년 무관 실시간 슬롯(표시 4교시 분리 rt4/rt5 포함). 1교시=rt1, 7교시=rt8.
    runs4 = _chains(4, not rules.get('lunchBreak', True)) if rules.get('maxRun3', True) else []
    for t in m['teachers']:
        if t in gangsa: continue   # 일반교사 근무 규칙은 강사에게 적용하지 않음
        restricted = t in available
        if restricted:
            for d in sorted({day for day,p in available[t]}):
                cm.Add(sum(occ_t[t,d,rt] for rt in real_by_day[d] if (t,d,rt) in occ_t) >= 1)
        # 1교시·7교시별 수업일 수 범위
        elif rules.get('firstLastDays', True):
            for tag, days, rt, (minimum,maximum) in first_last_periods(by_day, options.get('firstLastDays', FIRST_LAST)):
                free=[]
                for d in days:
                    occupied=occ_t.get((t,d,rt))
                    f=cm.NewBoolVar(f'{tag}_{t}_{d}')
                    cm.Add(f==1 if occupied is None else f + occupied == 1)
                    free.append(f)
                cm.Add(sum(free) >= len(days)-maximum); cm.Add(sum(free) <= len(days)-minimum)
        # 제약3: 하루 최대 시수 — 월4·화5·수3·목5·금5
        if rules.get('dailyMax', True):
            for d in range(5):
                daily=[occ_t[(t,d,rt)] for rt in real_by_day[d] if (t,d,rt) in occ_t]
                if daily:
                    cm.Add(sum(daily) <= options.get('dailyMax', DAILY_MAX)[d])
        # 수업 칸이 있는 요일마다 하루 최소 시수 적용
        if not restricted and daily_min and rules.get('dailyMin', True):
            for d in range(5):
                daily=[occ_t[(t,d,rt)] for rt in real_by_day[d] if (t,d,rt) in occ_t]
                if daily:
                    cm.Add(sum(daily) >= options.get('dailyMin', 2))
        # 제약4: 교사가 점유한 실시간 4개가 연속이면 금지.
        for d in range(5):
            for ch in runs4:
                vs=[occ_t[(t,d,rt)] for rt in ch if (t,d,rt) in occ_t]
                if len(vs)==4: cm.Add(sum(vs)<=3)

    total=sum(len(bu['units']) for bu in ban_unit.values())
    placed=sum(u['placed'] for bu in ban_unit.values() for u in bu['units'])
    return cm, slot, blocks, secs_b, y, ban_unit, place, total, placed

def teacher_occupancy(cm, slot, blocks, secs_b, y, ban_unit, place, teachers):
    # 실시간(rt) 기준 점유: occ[(t,d,rt)]
    raw=defaultdict(list)
    for kk,vs in place.items(): raw[kk].extend(vs)   # place는 (t,d,rt) 키
    for i,bu in ban_unit.items():
        g=bu['g']
        for u in bu['units']:
            for (d,p),var in u['cells'].items(): raw[(bu['t'],d,RT[g][p])].append(var)
    occ={}
    for (t,d,rt),vs in raw.items():
        if not vs: continue
        b=cm.NewBoolVar(f'occ_{t}_{d}_{rt}'); cm.AddMaxEquality(b,vs); occ[(t,d,rt)]=b
    return occ

def _step_cost(cm, count_terms, tag, weight):
    # count_terms: 불리언 변수 리스트. 주당 발생 횟수 n에 대해 1회=1,2회=2,3회=4,4회=8,5회=16 (2배씩) ×weight
    # 비용 = ge1 + ge2 + 2*ge3 + 4*ge4 + 8*ge5  (= 1,2,4,8,16 누적)
    if not count_terms: return 0
    n=cm.NewIntVar(0,len(count_terms),f'n_{tag}'); cm.Add(n==sum(count_terms))
    ges=[]
    for k,add in [(1,1),(2,1),(3,2),(4,4),(5,8)]:
        gk=cm.NewBoolVar(f'ge{k}_{tag}')
        cm.Add(n>=k).OnlyEnforceIf(gk); cm.Add(n<=k-1).OnlyEnforceIf(gk.Not())
        ges.append(add*gk)
    return weight*sum(ges)

def discomfort_terms(cm, occ, teachers, weights, teacher_hours, *, rules=None, options=None):
    options = options or {}
    rules = options.get('rules', {}) if rules is None else rules
    by_day = periods_by_day(calendar_cells(options))
    real_by_day = {d:real_periods(ps) for d,ps in by_day.items()}
    def w(k): return int(weights.get(k, 1))
    # occ는 실시간(rt) 기준. rt: 1교시=rt1 … 7교시=rt8. rt4=1·2학년 4교시, rt5=3학년 4교시.
    runs3 = _chains(3, not (rules or {}).get('lunchBreak', True))
    pen={}
    for t in teachers:
        terms=[]
        busy_days = []
        for d in range(5):
            daily = [occ[t,d,rt] for rt in real_by_day[d] if (t,d,rt) in occ]
            if len(daily) < 5:
                continue
            n = sum(daily)
            busy = cm.NewBoolVar(f'over4_{t}_{d}')
            cm.Add(n >= 5).OnlyEnforceIf(busy)
            cm.Add(n <= 4).OnlyEnforceIf(busy.Not())
            busy_days.append(busy)
        terms.append(_step_cost(cm, busy_days, f'over4_{t}', w('over4')))
        for _, days, rt, (minimum,_) in first_last_periods(by_day, options.get('firstLastDays', FIRST_LAST)):
            occupied = [occ[t,d,rt] for d in days if (t,d,rt) in occ]
            if occupied:
                terms.append(w('firstlast')*(sum(occupied) - minimum))
        # (D) 점심끼임: 주당 횟수 1=1,2=2,3=4,4=8,5=16. 끼임 = 그 날 점심 직전·직후 모두 수업.
        #     1·2학년 점심: rt4(4교시) 직후 rt6(5교시). 3학년 점심: rt3(3교시) 직후 rt5(4교시).
        lunch_days=[]
        for d in range(5):
            day_lunch=[]
            if (t,d,4) in occ and (t,d,6) in occ:
                lp=cm.NewBoolVar(f'lunA_{t}_{d}')
                cm.AddBoolAnd([occ[(t,d,4)],occ[(t,d,6)]]).OnlyEnforceIf(lp)
                cm.AddBoolOr([occ[(t,d,4)].Not(),occ[(t,d,6)].Not()]).OnlyEnforceIf(lp.Not())
                day_lunch.append(lp)
            if (t,d,3) in occ and (t,d,5) in occ:
                lp=cm.NewBoolVar(f'lunB_{t}_{d}')
                cm.AddBoolAnd([occ[(t,d,3)],occ[(t,d,5)]]).OnlyEnforceIf(lp)
                cm.AddBoolOr([occ[(t,d,3)].Not(),occ[(t,d,5)].Not()]).OnlyEnforceIf(lp.Not())
                day_lunch.append(lp)
            if day_lunch:
                dl=cm.NewBoolVar(f'lunday_{t}_{d}'); cm.AddMaxEquality(dl,day_lunch); lunch_days.append(dl)
        terms.append(_step_cost(cm, lunch_days, f'lun_{t}', w('lunch')))
        # (E) 3연강(점심 끼임 포함): 주당 횟수 1=1,2=2,3=4,4=8,5=16. 연속 3칸 사슬 점유.
        run3_starts=[]
        for d in range(5):
            for ch in runs3:
                if all((t,d,rt) in occ for rt in ch):
                    r3=cm.NewBoolVar(f'r3_{t}_{d}_{ch[0]}_{ch[2]}')
                    cm.AddBoolAnd([occ[(t,d,rt)] for rt in ch]).OnlyEnforceIf(r3)
                    cm.AddBoolOr([occ[(t,d,rt)].Not() for rt in ch]).OnlyEnforceIf(r3.Not())
                    run3_starts.append(r3)
        terms.append(_step_cost(cm, run3_starts, f'run_{t}', w('run3')))
        if terms:
            lo, hi = score_bounds(weights, teacher_hours.get(t, 0), options)
            P=cm.NewIntVar(lo,hi,f'pen_{t}'); cm.Add(P==sum(terms)); pen[t]=P
    return pen


def extract(m, solver, slot, blocks, y, ban_unit):
    positions = {}
    slots = []
    for (g, bc, si), cells in slot.items():
        for (d, p), v in cells.items():
            if solver.Value(v):
                positions[g, bc, si] = d, p
                slots.append(dict(g=g, block=bc, slot=si, d=d, p=p))
    sp, bp, up = [], [], []
    for i, row in enumerate(m['blocks']):
        g, bc = row['grade'], row['block']
        for si in range(blocks[g, bc]['len']):
            if solver.Value(y[i, si]):
                d, p = positions[g, bc, si]
                sp.append(dict(g=g, block=bc, div=row['div'], sub=row['subject'], t=row['teacher'], d=d, p=p, rowId=row['rowId']))
    for i, bu in ban_unit.items():
        for u in bu['units']:
            base = dict(g=bu['g'], cls=bu['cls'], sub=bu['sub'], t=bu['t'], rowId=m['bans'][i]['rowId'])
            hit = [(d,p) for (d,p), v in u['cells'].items() if solver.Value(v)]
            if hit:
                d, p = hit[0]
                bp.append(dict(base, d=d, p=p))
            else:
                up.append(base)
    return dict(SEC_PLACE=sp, BAN_PLACE=bp, UNPLACED=up, blockSlots=slots)


def solve(m, options, limits, progress=None, solver_factory=cp_model.CpSolver, warm_start=None):
    """Only strict-stage solutions can be adopted; starting points are soft hints."""
    result = {'stages': [], 'status': 'UNKNOWN', 'adoptedStage': None}
    start_hint, strict_hint, best_placed, best_max = {}, {}, None, None
    start_limit = options.get('startLimit', 0)
    initial = dict(stage='0', relaxed='daily_min', status='SKIPPED', objective=None, wall_time=0, adopted=False)
    result['stages'].append(initial)
    if warm_start is not None:
        hints.validate_result(warm_start)
        initial['reason'] = 'previous_result'
    elif start_limit > 0:
        initial['status'] = 'RUNNING'
        if progress:
            progress(dict(state='실행 중', stage='0', stages=result['stages']))
        cm, slot, blocks, secs_b, y, ban_unit, place, total, placed = build(
            m, options['pairAllowList'], options['gangsaDayCount'], options['blockTimeBan'], options['dependents'],
            daily_min=False, options=options)
        cm.Maximize(placed)
        s0 = solver_factory()
        s0.parameters.max_time_in_seconds = start_limit
        s0.parameters.num_search_workers = 16
        s0.parameters.num_violation_ls = 1
        status = s0.Solve(cm)
        valid = status in (cp_model.OPTIMAL, cp_model.FEASIBLE)
        initial.update(status=s0.StatusName(status), objective=s0.ObjectiveValue() if valid else None, wall_time=s0.WallTime())
        if valid:
            start_hint = hints.capture(s0, slot, y, ban_unit)
        result['warmStart'] = dict(source='relaxed_daily_min', hintedVariables=len(start_hint))
    else:
        initial['reason'] = 'zero_limit'
    teachers = [t for t in m['teachers'] if t not in m['gangsa']]
    bounds = [score_bounds(options['weights'], m['teacherTotal'].get(t, 0), options) for t in teachers]
    lo = min([b[0] for b in bounds] or [0])
    hi = max([b[1] for b in bounds] or [0])
    for index, name in enumerate(('1', '2', '2.5')):
        if index and (limits[index] == 0 or (index == 2 and best_max is None)):
            result['stages'].append(dict(stage=name, status='SKIPPED', objective=None, wall_time=0, adopted=False))
            continue
        if progress:
            progress(dict(state='실행 중', stage=name, stages=result['stages']))
        cm, slot, blocks, secs_b, y, ban_unit, place, total, placed = build(
            m, options['pairAllowList'], options['gangsaDayCount'], options['blockTimeBan'], options['dependents'],
            options=options)
        pen = None
        if index == 0:
            if warm_start is not None:
                start_hint, result['warmStart'] = hints.from_result(m, warm_start, slot, y, ban_unit, options)
            hints.apply(cm, slot, y, ban_unit, start_hint)
            cm.Maximize(placed)
        else:
            cm.Add(placed == best_placed)
            hints.apply(cm, slot, y, ban_unit, strict_hint)
            occ = teacher_occupancy(cm, slot, blocks, secs_b, y, ban_unit, place, m['teachers'])
            pen = discomfort_terms(cm, occ, teachers, options['weights'], m['teacherTotal'], options=options)
            maxpen = cm.NewIntVar(lo, hi, 'maxpen')
            for v in pen.values():
                cm.Add(maxpen >= v)
            if index == 1:
                cm.Minimize(maxpen)
            else:
                cm.Add(maxpen <= best_max)
                total_pen = cm.NewIntVar(sum(b[0] for b in bounds), sum(b[1] for b in bounds), 'totpen')
                cm.Add(total_pen == sum(pen.values()))
                cm.Minimize(total_pen)
        s = solver_factory()
        s.parameters.max_time_in_seconds = limits[index]
        s.parameters.num_search_workers = 16 if index == 0 else 8
        if index == 0:
            s.parameters.num_violation_ls = 1
        status = s.Solve(cm)
        valid = status in (cp_model.OPTIMAL, cp_model.FEASIBLE)
        stage = dict(stage=name, status=s.StatusName(status), objective=s.ObjectiveValue() if valid else None,
                     wall_time=s.WallTime(), adopted=False)
        result['stages'].append(stage)
        if valid:
            for prior in result['stages']:
                prior['adopted'] = False
            stage['adopted'] = True
            result.update(extract(m, s, slot, blocks, y, ban_unit))
            result.update(status='SUCCESS', adoptedStage=name, total=total, placed=int(s.Value(placed)))
            if index == 0:
                best_placed = int(s.Value(placed))
                strict_hint = hints.capture(s, slot, y, ban_unit, include_bans=False)
            elif index == 1:
                best_max = int(s.Value(maxpen))
            if pen is not None:
                result['scores'] = {t: int(s.Value(v)) for t, v in pen.items()}
        elif index == 0:
            result['status'] = stage['status']
            break
    if result['status'] == 'SUCCESS' and 'scores' not in result:
        # Evaluate the same CP expressions on the adopted first-stage occupancy.
        cm = cp_model.CpModel()
        occ = {}
        for row in result['SEC_PLACE'] + result['BAN_PLACE']:
            key = row['t'], row['d'], RT[row['g']][row['p']]
            occ[key] = cm.NewConstant(1)
        # Candidate keys matter for the notebook's first/last terms.
        for row in m['blocks'] + m['bans']:
            for d, p in calendar_cells(options):
                key = row['teacher'], d, RT[row['grade']][p]
                if key not in occ:
                    occ[key] = cm.NewConstant(0)
        penalties = discomfort_terms(cm, occ, teachers, options['weights'], m['teacherTotal'], options=options)
        evaluator = cp_model.CpSolver()
        evaluator.Solve(cm)
        result['scores'] = {t: int(evaluator.Value(v)) for t, v in penalties.items()}
    return result
