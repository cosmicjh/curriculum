import copy
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.request import Request, urlopen
from urllib.error import HTTPError

from ortools.sat.python import cp_model
from tt_solver.validation import validate, DEFAULT_OPTIONS, POLICY_RULE_IDS, score_bounds, result_parameters
from tt_solver.engine import build, solve, extract, discomfort_terms
from tt_solver.checker import check
from tt_solver.runner import run, read_json, atomic_json
from tt_solver.server import make_server, Runs, serve
from tt_solver.excel import write_excel
from tt_solver.calendar import CELLS, parameter_defaults
from tt_solver.rules import coupled_section_groups
import openpyxl


def moving():
    return {'_type':'시간표_솔버모델','_version':1,'teachers':['가상강사'],'buja':[],'gangsa':['가상강사'],
            'blocks':[dict(grade='2',block='2A',blockLen=2,div='2A1',subject='가상선택',teacher='가상강사',hours=2)],'bans':[]}


def full_class(grade='1'):
    m = moving()
    m['blocks'] = []
    m['classes'] = {grade:1}
    m['bans'] = [dict(grade=grade, cls='1',subject='가상수업',teacher='가상강사',hours=31,art=False)]
    return m


NORMAL_CELLS = [(0,2),(0,7),(1,1),(1,5),(2,1),(2,3),(3,3),(3,7),(4,1),(4,3),(4,5),(4,7)]


def normal_class():
    m = full_class()
    m['teachers'].append('가상교사')
    m['bans'][0]['hours'] = 19
    for i in range(12):
        m['bans'].append(dict(grade='1',cls='1',subject=f'가상과목{i}',teacher='가상교사',hours=1,art=False))
    return m


class EngineTests(unittest.TestCase):
    def normalized(self, m, opt=None):
        m, o, errors = validate(m, dict({'startLimit': 0}, **(opt or {})))
        self.assertEqual(errors, [])
        return m,o

    def constrained(self, m, placements=(), opt=None):
        m,o = self.normalized(m,opt)
        values = build(m,o['pairAllowList'],o['gangsaDayCount'],o['blockTimeBan'],o['dependents'])
        cm,slot,blocks,sb,y,bu,place,total,placed=values
        cm.Maximize(placed)
        for index,d,p in placements:
            cm.Add(bu[index]['units'][0]['cells'][d,p] == 1)
        s=cp_model.CpSolver();s.parameters.max_time_in_seconds=5;s.parameters.num_search_workers=8
        status=s.Solve(cm)
        return m,o,s,status,values

    def test_coupled_sections_use_subject_hours_within_grade_block_and_division(self):
        row = dict(grade='2', block='2A', div='2A1', blockLen=3, subject='선택', teacher='가상강사', hours=2)
        career = dict(row, subject='가상진로', teacher='가상강사2', hours=1)
        split = dict(career, subject=row['subject'])
        full = dict(row, subject='가상병렬', teacher='가상강사3', hours=3)
        cases = [
            ([row, career], [[0,1]]),
            ([row, split], []),
            ([row, dict(career, hours=2)], []),
            ([row], []),
            ([full], []),
            ([row, career, full], [[0,1]]),
            ([dict(row, hours=1), career, split], [[0,2,1]]),
            *[([row, dict(career, **{key:value})], []) for key,value in
              [('grade','3'), ('block','2B'), ('div','2A2')]],
        ]
        for rows, expected in cases:
            with self.subTest(rows=rows):
                self.assertEqual(coupled_section_groups(rows), expected)

    def test_coupled_sections_reject_forced_overlap_with_all_policy_rules_off(self):
        source = read_json(Path('modules/allocation/tests/fixtures/timetable-cpsat/coupled-sections/input.json'))
        m, o = self.normalized(source['model'], dict(source['options'], rules=dict.fromkeys(POLICY_RULE_IDS, False)))
        cm, slot, blocks, _, y, ban_unit, *_ = build(m, [], {}, options=o)
        solver = cp_model.CpSolver()
        self.assertIn(solver.Solve(cm), (cp_model.FEASIBLE, cp_model.OPTIMAL))
        result = extract(m, solver, slot, blocks, y, ban_unit)
        result['scores'] = check(m, result, o)['scores']
        self.assertTrue(check(m, result, o)['ok'])
        for i in (0, 1):
            cm.Add(y[i,0] == 1)
        self.assertEqual(solver.Solve(cm), cp_model.INFEASIBLE)

    def test_coupled_section_checker_rejects_isolated_overlap(self):
        cases = read_json(Path('modules/allocation/tests/fixtures/timetable-cpsat/checker-rules.json'))
        case = next(c for c in cases if c['name'] == 'coupled-section-overlap')
        options = dict(case['options'], rules=dict.fromkeys(POLICY_RULE_IDS, False))
        self.assertTrue(check(case['model'], case['valid'], options)['ok'])
        self.assertEqual(check(case['model'], case['invalid'], options)['errors'], ['2+1 결합 분반 시간 중복'])

    def test_non_overlap_groups(self):
        folder = Path('modules/allocation/tests/fixtures/timetable-cpsat/non-overlap')
        source = read_json(folder/'input.json')
        m,o = self.normalized(source['model'], source['options'])
        for case in read_json(folder/'validation.json'):
            self.assertEqual(validate(m, dict(o, **case['options']))[2], case['errors'])
        disabled = dict(o, rules={'subjectNonOverlap':False})
        for subjects in ([], ['배당 없음']):
            self.normalized(m, dict(disabled, nonOverlapGroups=[dict(scope='grade', subjects=subjects)]))
        cases = read_json(folder/'checker.json')
        self.assertTrue(check(m, cases[0]['result'], o)['ok'])
        for case in cases[-2:]:
            self.assertEqual(check(m, case['result'], o)['errors'], ['과목 시간 겹침'])
            self.assertTrue(check(m, case['result'], disabled)['ok'])
        empty = dict(nonOverlapGroups=[], rules=dict(dailyMin=False, subjectNonOverlap=True))
        self.assertEqual(result_parameters(m, empty), {'rules':{'dailyMin':False}})
        for settings,expected in ((o,cp_model.INFEASIBLE), (disabled,cp_model.OPTIMAL)):
            cm,slot,_,_,y,bu,*_ = build(m, [], {}, options=settings)
            cm.Add(slot['3','3A',0][0,4] == 1)
            cm.Add(y[0,0] == 1)
            cm.Add(bu[0]['units'][0]['cells'][0,4] == 1)
            self.assertEqual(cp_model.CpSolver().Solve(cm), expected)

    def test_rule_parameter_fixture_checks_and_validation(self):
        folder=Path('modules/allocation/tests/fixtures/timetable-cpsat/rule-params')
        source=read_json(folder/'input.json')
        m,o=self.normalized(source['model'],source['options'])
        for case in read_json(folder/'rule-checks.json'):
            with self.subTest(options=case['options']):
                self.assertEqual(check(m,case['result'],dict(o, **case['options'])),case['expected'])
        for case in read_json(folder/'validation.json'):
            with self.subTest(options=case['options']):
                self.assertEqual(validate(source['model'],dict(o, **case['options']))[2],case['errors'])
        valid=read_json(folder/'checker.json')[0]['result']
        bad=copy.deepcopy(valid)
        bad['BAN_PLACE'][0].update(d=2,p=7)
        self.assertIn('수업 시간 범위',check(m,bad,o)['errors'])
        self.assertTrue(check(m,valid,o)['ok'])

    def test_checked_days_require_actual_lessons(self):
        folder = Path('modules/allocation/tests/fixtures/timetable-cpsat/availability-days')
        source = read_json(folder/'input.json')
        model, options = self.normalized(source['model'], source['options'])
        result = read_json(folder/'checker.json')[0]['result']
        self.assertTrue(check(model,result,options)['ok'])
        home = next(r for r in result['BAN_PLACE'] if r['t'] == '가상교사')
        for row in result['SEC_PLACE'] + result['blockSlots']:
            row.update(d=home['d'],p=5-home['p'])
        self.assertEqual(check(model,result,options)['errors'], ['배치 가능 요일 수업 없음'])
        zero = {'가상교사':[0,None,None,None,None]}
        single = dict(source['model'],bans=[])
        self.assertEqual(validate(model,dict(options,teacherDayHours=zero))[2],
                         ['가상교사 월요일: 체크한 요일의 수업 시간은 0으로 지정할 수 없습니다.'])
        self.assertEqual(validate(single,options)[2], ['가상교사: 체크한 요일 수가 주 시수를 초과합니다.'])
        off = dict(options,rules={'teacherAvailability':False,'dailyMin':False,'firstLastDays':False})
        instructors = dict(options,gangsa=model['teachers'])
        self.assertTrue(check(model,result,off)['ok'])
        self.assertTrue(check(model,dict(result,scores={}),instructors)['ok'])
        for relaxed in (off,instructors):
            self.normalized(single,dict(relaxed,teacherDayHours=zero))

    def test_teacher_day_hours_validation_and_result(self):
        folder = Path('modules/allocation/tests/fixtures/timetable-cpsat/teacher-day-hours')
        source = read_json(folder/'input.json')
        model,options = self.normalized(source['model'], source['options'])
        for case in read_json(folder/'validation.json'):
            with self.subTest(options=case['options']):
                self.assertEqual(validate(source['model'], dict(source['options'], **case['options']))[2], case['errors'])
        valid = read_json(folder/'checker.json')[0]['result']
        self.assertTrue(check(model, valid, options)['ok'])
        for case in read_json(folder/'rule-checks.json'):
            self.assertEqual(check(model, case['result'], dict(options, **case['options'])), case['expected'])

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            for specified in (options['teacherDayHours'], {'가상강사':[None]*5}):
                settings = dict(source['options'], teacherDayHours=specified)
                result = run(source['model'], settings, out, limits=(5,0,0))
                self.assertEqual(result['status'], 'SUCCESS')
                workbook = openpyxl.load_workbook(out/'result.xlsx', read_only=True)
                try:
                    saved = next(json.loads(v) for k,v in workbook['검증 요약'].values if k == '옵션')
                finally:
                    workbook.close()
                self.assertEqual(saved, result['options'])
                if specified == options['teacherDayHours']:
                    self.assertEqual(saved['teacherDayHours'], specified)
                    lessons = [row for row in result['BAN_PLACE']+result['SEC_PLACE'] if row['t'] == '가상강사']
                    self.assertEqual([row['d'] for row in lessons], [1,1])
                else:
                    self.assertNotIn('teacherDayHours', saved)

    def test_new_cell_options_reject_duplicates_and_legacy_cells_normalize(self):
        source=read_json(Path('modules/allocation/tests/fixtures/timetable-cpsat/rule-params/input.json'))
        raw,options=source['model'],source['options']
        def overrides(cells):
            return {
                'calendar': cells,
                'leadExclusion': {'cells':cells,'exceptSubjects':[]},
                'fixedPlacements': [{'grade':'3','subject':'지정','cells':cells}],
                'teacherAvailability': {'가상부장':cells},
                'blockTimeBan': {'3A':cells},
            }
        prefixes=['수업 칸은 중복 없는','부장 제외 칸과 예외','고정 배치의 학년','교사별 배치 가능 칸은']
        duplicates=overrides([[4,1],[4.0,1.0]])
        duplicates.pop('blockTimeBan')
        for (key,value),prefix in zip(duplicates.items(),prefixes):
            with self.subTest(key=key):
                _,_,errors=validate(raw,dict(options, **{key:value}))
                self.assertTrue(any(e.startswith(prefix) for e in errors),errors)
        floats=overrides([[4.0,1.0]])
        floats['calendar']=[[float(d),float(p)] for d,p in options['calendar']]
        floats['blockTimeBan']={'3A':[[4,1],[1,2],[4.0,1.0]]}
        _,o=self.normalized(raw,dict(options, **floats))
        lists=[o['calendar'],o['leadExclusion']['cells'],o['fixedPlacements'][0]['cells'],
               o['teacherAvailability']['가상부장'],o['blockTimeBan']['3A']]
        self.assertTrue(all(type(n) is int for cells in lists for cell in cells for n in cell))
        self.assertIs(type(floats['leadExclusion']['cells'][0][0]),float)
        self.assertEqual(o['blockTimeBan'],{'3A':[[4,1],[1,2]]})
        self.assertEqual(len(floats['blockTimeBan']['3A']),3)

    def test_explicit_split_eligibility_per_class_and_teacher(self):
        source=read_json(Path('modules/allocation/tests/fixtures/timetable-cpsat/rule-params/input.json'))
        raw,options=source['model'],source['options']
        row=next(r for r in raw['bans'] if r['subject']=='실습')
        row['hours']=1
        raw['bans'].append(dict(row,hours=2))
        self.normalized(raw,options)
        raw['bans'][-1]['teacher']='가상교사'
        error='실습: 2+1 과목의 학급·교사별 반수업은 주 3시간이어야 합니다.'
        self.assertEqual(validate(raw,options)[2],[error])
        disabled=dict(options,rules={'artSplit':False})
        self.normalized(raw,disabled)
        for split in (['없는 과목'],'실습'):
            self.assertEqual(validate(raw,dict(disabled,splitSubjects=split))[2],['2+1 과목은 반수업 과목명 배열이어야 합니다.'])
        inherited=dict(options)
        inherited.pop('splitSubjects')
        row['art']=True
        self.normalized(raw,inherited)
        self.assertNotIn('실습', parameter_defaults(raw)['splitSubjects'])

    def test_default_split_skips_one_hour_career_subject(self):
        raw = full_class('3')
        filler = raw['bans'][0]
        raw['bans'] = [
            dict(filler, subject='가상진로', hours=1, art=True),
            dict(filler, subject='가상미술', hours=1, art=True),
            dict(filler, subject='가상미술', hours=2),
            dict(filler, hours=27),
        ]
        self.assertEqual(parameter_defaults(raw)['splitSubjects'], ['가상미술'])
        model, options = self.normalized(raw)
        result = solve(model, options, (5,0,0))
        self.assertEqual(result['status'], 'SUCCESS')
        self.assertTrue(check(model,result,options)['ok'])
        self.assertEqual([(r['d'],r['p']) for r in result['BAN_PLACE'] if r['sub']=='가상진로'], [(4,1)])
        art = [r for r in result['BAN_PLACE'] if r['sub']=='가상미술']
        self.assertEqual(sorted(sum(r['d']==day for r in art) for day in {r['d'] for r in art}), [1,2])

    def test_checker_requires_three_placements_only_for_enabled_explicit_split(self):
        raw=full_class()
        raw['bans'][0].update(subject='실습',hours=2,art=True)
        model,options=self.normalized(raw,{'calendar':[[0,2],[0,3]]})
        result=dict(BAN_PLACE=[dict(g='1',cls='1',sub='실습',t='가상강사',d=0,p=p,rowId='bans:0') for p in (2,3)],scores={})
        self.assertTrue(check(model,result,options)['ok'])
        explicit=dict(options,splitSubjects=['실습'])
        self.assertEqual(check(model,result,explicit)['errors'],['지정 과목 2+1 연강'])
        self.assertTrue(check(model,result,dict(explicit,rules={'artSplit':False}))['ok'])

    def test_daily_conflict_requires_an_assigned_regular_teacher_without_active_availability(self):
        instructor=moving()
        daily_max=[1]*5
        self.normalized(instructor,{'dailyMax':daily_max})
        model=dict(instructor,gangsa=[])
        self.normalized(dict(model,blocks=[]),{'dailyMax':daily_max})
        calendar=[[0,2],[1,2]]
        options=dict(calendar=calendar,dailyMax=[1,2,0,0,0])
        conflict=['월요일: 하루 최소 시수가 요일별 최대 시수보다 큽니다.']
        self.assertEqual(validate(model,options)[2],conflict)
        for rule in ('dailyMin','dailyMax'):
            self.normalized(model,dict(options,rules={rule:False}))
        self.normalized(model,dict(options,dailyMax=[2,2,0,0,0]))
        restricted=dict(options,teacherAvailability={model['teachers'][0]:[[1,2]]})
        self.normalized(model,restricted)
        self.assertEqual(validate(model,dict(restricted,rules={'teacherAvailability':False}))[2],conflict)

        another='다른 일반교사'
        with_idle=dict(model,teachers=[*model['teachers'],another])
        self.normalized(with_idle,restricted)
        with_assigned=dict(with_idle,blocks=[*model['blocks'],dict(model['blocks'][0],teacher=another,div='2A2')])
        self.assertEqual(validate(with_assigned,restricted)[2],conflict)

    def test_availability_exempts_daily_minimum_and_first_last_limits_only(self):
        teacher='가상교사'
        raw=full_class()
        raw['teachers'].append(teacher)
        raw['bans'][0]['hours']=2
        raw['bans'] += [dict(raw['bans'][0],subject=sub,teacher=teacher,hours=1) for sub in ('반수업 A','반수업 B')]
        options=dict(calendar=[[0,1],[0,7],[1,1],[1,7]],dailyMin=2,dailyMax=[1,2,0,0,0],
                     teacherAvailability={teacher:[[1,1],[1,7]]},weights=dict(over4=-3,firstlast=7,lunch=4,run3=5))
        model,o=self.normalized(raw,options)
        result=solve(model,o,(5,5,5))
        self.assertEqual(result['status'],'SUCCESS')
        self.assertEqual(result['adoptedStage'],'2.5')
        self.assertEqual(sorted((r['d'],r['p']) for r in result['BAN_PLACE'] if r['t']==teacher),[(1,1),(1,7)])
        report=check(model,result,o)
        self.assertEqual(report,dict(ok=True,status='검증 통과',errors=[],scores={teacher:-14}))
        lo,hi=score_bounds(o['weights'],2,o)
        self.assertLessEqual(lo,result['scores'][teacher])
        self.assertLessEqual(result['scores'][teacher],hi)
        self.assertEqual(check(model,result,dict(o,rules={'dailyMin':False,'firstLastDays':False})),report)
        self.assertEqual(check(model,result,dict(o,rules={'teacherAvailability':False}))['errors'],
                         ['일반교사 1·7교시 일수','일반교사 요일별 시수'])
        low_max=dict(o,dailyMax=[1,1,0,0,0])
        self.assertIn('일반교사 요일별 시수',check(model,result,low_max)['errors'])
        self.assertEqual(solve(model,low_max,(5,0,0))['status'],'INFEASIBLE')
        for rule in ('dailyMin','firstLastDays'):
            with self.subTest(disabled_rule=rule):
                _,strict=self.normalized(raw,dict(options,dailyMax=[2,2,0,0,0],rules={'teacherAvailability':False,rule:False}))
                self.assertEqual(solve(model,strict,(5,0,0))['status'],'INFEASIBLE')

    def test_out_of_calendar_rows_rejected_and_excluded_from_counts(self):
        folder=Path('modules/allocation/tests/fixtures/timetable-cpsat/rule-params')
        source=read_json(folder/'input.json')
        m,o=self.normalized(source['model'],source['options'])
        result=read_json(folder/'checker.json')[0]['result']
        split_index=next(i for i,r in enumerate(result['BAN_PLACE']) if r['sub']=='실습')
        for kind,index,error in [('BAN_PLACE',split_index,'수업 시간 범위'),('SEC_PLACE',0,'수업 시간 범위'),
                                 ('blockSlots',0,'블록 시간 범위')]:
            missing=copy.deepcopy(result)
            missing[kind].pop(index)
            partial=check(m,missing,o)
            for d,p in [(5,2),(2,7),(0,8)]:
                with self.subTest(kind=kind,d=d,p=p):
                    invalid=copy.deepcopy(result)
                    invalid[kind][index].update(d=d,p=p)
                    self.assertEqual(check(m,invalid,o),dict(partial,errors=sorted([*partial['errors'],error])))

    def test_calendar_defaults_narrow_and_empty_fixed_placement_rejects(self):
        m=full_class('3')
        m['bans'][0].update(hours=29)
        m['bans'].append(dict(m['bans'][0],subject='진로',hours=1))
        calendar=[list(cell) for cell in CELLS if cell != (4,1)]
        _,_,errors=validate(m,{'calendar':calendar})
        self.assertEqual(errors,['3학년 진로: 고정 배치 칸이 수업 칸 안에 없습니다.'])
        _,_,errors=validate(m,{'calendar':calendar,'fixedPlacements':[dict(grade='3',subject='진로',cells=[[2,1]])]})
        self.assertEqual(errors,[])

    def test_custom_calendar_result_and_excel(self):
        folder=Path('modules/allocation/tests/fixtures/timetable-cpsat/rule-params')
        source=read_json(folder/'input.json')
        with tempfile.TemporaryDirectory() as directory:
            result=run(source['model'],source['options'],directory,limits=(10,5,5))
            self.assertEqual(result['status'],'SUCCESS',result['checker'])
            self.assertEqual(result['options']['calendar'],source['options']['calendar'])
            self.assertEqual(result['options']['dailyMax'],[3,3,2,3,3])
            with open(Path(directory)/'result.xlsx','rb') as handle:
                wb=openpyxl.load_workbook(io.BytesIO(handle.read()))
            grid=wb['이동수업 배치표']
            self.assertEqual(grid['F4'].value,'3A')
            self.assertEqual(grid['D10'].fill.fgColor.rgb,'00EFEFEF')
            self.assertNotEqual(grid['B4'].fill.fgColor.rgb,'00EFEFEF')
            summary={row[0]:row[1] for row in wb['검증 요약'].values if len(row)>1}
            self.assertEqual(json.loads(summary['옵션']),result['options'])
            wb.close()

    def test_actual_fourth_period_separate_and_teacher_overlap(self):
        m=moving();m['blocks'][0]['blockLen']=1;m['blocks'][0]['hours']=1
        m['blocks'].append(dict(m['blocks'][0],grade='3',block='3A',div='3A1'))
        normalized,o=self.normalized(m)
        values=build(normalized,[],{})
        cm,slot=values[:2]
        cm.Add(slot['2','2A',0][1,4] == 1);cm.Add(slot['3','3A',0][1,4] == 1)
        s=cp_model.CpSolver();self.assertIn(s.Solve(cm),(cp_model.FEASIBLE,cp_model.OPTIMAL))
        cm.Add(slot['2','2A',0][1,4] == 0)
        self.assertEqual(s.Solve(cm),cp_model.INFEASIBLE)
        values=build(normalized,[],{});cm,slot=values[:2]
        cm.Add(slot['2','2A',0][1,3] == 1);cm.Add(slot['3','3A',0][1,3] == 1)
        self.assertEqual(s.Solve(cm),cp_model.INFEASIBLE)

    def test_block_once_per_day_and_forbidden(self):
        m,o=self.normalized(moving())
        values=build(m,[],{}, {'2A':[[1,2]]});cm,slot=values[:2]
        cm.Add(slot['2','2A',0][1,2] == 1)
        s=cp_model.CpSolver();self.assertEqual(s.Solve(cm),cp_model.INFEASIBLE)
        values=build(m,[],{});cm,slot=values[:2]
        cm.Add(slot['2','2A',0][1,2] == 1);cm.Add(slot['2','2A',1][1,5] == 1)
        self.assertEqual(s.Solve(cm),cp_model.INFEASIBLE)

    def test_same_grade_blocks_cannot_overlap(self):
        m=moving();m['blocks'][0].update(blockLen=1,hours=1)
        m['teachers'].append('다른강사');m['gangsa'].append('다른강사')
        m['blocks'].append(dict(m['blocks'][0],block='2B',div='2B1',teacher='다른강사'))
        m,o=self.normalized(m);values=build(m,[],{});cm,slot=values[:2]
        for bc in ('2A','2B'):cm.Add(slot['2',bc,0][1,2] == 1)
        self.assertEqual(cp_model.CpSolver().Solve(cm),cp_model.INFEASIBLE)

    def test_grade3_career_and_lead_exception(self):
        m=full_class('3');m['buja']=['가상강사'];m['bans'][0]['hours']=30
        m['bans'].append(dict(m['bans'][0],subject='진로',hours=1))
        norm,o,s,st,values=self.constrained(m)
        self.assertIn(st,(cp_model.OPTIMAL,cp_model.FEASIBLE))
        self.assertEqual(s.Value(values[5][1]['units'][0]['cells'][4,1]),1)
        _,_,_,st,_=self.constrained(m,[(0,4,1)])
        self.assertEqual(st,cp_model.INFEASIBLE)

    def test_gangsa_day_limit_is_upper_bound(self):
        m=moving();m,o=self.normalized(m,{'gangsaDayCount':{'가상강사':1}})
        result=solve(m,o,(5,0,0));self.assertEqual(result['status'],'INFEASIBLE')
        m=moving();m['blocks'][0].update(blockLen=1,hours=1)
        m,o=self.normalized(m,{'gangsaDayCount':{'가상강사':2}})
        result=solve(m,o,(5,0,0));self.assertEqual(result['status'],'SUCCESS')
        self.assertEqual(len({r['d'] for r in result['SEC_PLACE']}),1)

    def test_art_two_plus_one(self):
        m=full_class();m['bans'][0]['hours']=28
        m['bans'].append(dict(m['bans'][0],hours=3,subject='가상미술',art=True))
        _,_,_,st,_=self.constrained(m,[(1,1,2)])
        self.assertIn(st,(cp_model.OPTIMAL,cp_model.FEASIBLE))
        m,o=self.normalized(m);values=build(m,[],{});cm=values[0];units=values[5][1]['units']
        for u,p in zip(units,(2,3,5)):cm.Add(u['cells'][1,p] == 1)
        self.assertEqual(cp_model.CpSolver().Solve(cm),cp_model.INFEASIBLE)
        values=build(m,[],{});cm=values[0];units=values[5][1]['units']
        for u,(d,p) in zip(units,[(1,4),(1,5),(2,2)]):cm.Add(u['cells'][d,p] == 1)
        self.assertEqual(cp_model.CpSolver().Solve(cm),cp_model.INFEASIBLE)

    def test_normal_rules_and_separated_pair(self):
        m=normal_class();m['bans'][9]['subject']=m['bans'][11]['subject']='가상쌍'
        placements=[(i+1,d,p) for i,(d,p) in enumerate(NORMAL_CELLS)]
        norm,o,s,st,v=self.constrained(m,placements,{'pairAllowList':['가상쌍']})
        self.assertIn(st,(cp_model.OPTIMAL,cp_model.FEASIBLE))
        _,_,_,st,_=self.constrained(m,placements)
        self.assertEqual(st,cp_model.INFEASIBLE)
        m['bans'][9]['subject']='다른과목';m['bans'][10]['subject']='가상쌍'
        _,_,_,st,_=self.constrained(m,placements,{'pairAllowList':['가상쌍']})
        self.assertEqual(st,cp_model.INFEASIBLE)

    def test_dependents(self):
        m=moving();m['blocks'][0].update(blockLen=2,hours=1)
        m['teachers'].append('다른강사');m['gangsa'].append('다른강사')
        m['blocks'].append(dict(m['blocks'][0],subject='종속',div='2A2',teacher='다른강사'))
        m,o=self.normalized(m,{'dependents':[{'subject':'가상선택','follows':['종속']}]})
        values=build(m,[],{},dependents=o['dependents']);cm=values[0];y=values[4]
        cm.Add(y[0,0] == 1);cm.Add(y[1,0] == 1)
        self.assertEqual(cp_model.CpSolver().Solve(cm),cp_model.INFEASIBLE)

    def test_statuses_and_prior_solution_survives(self):
        m,o=self.normalized(moving())
        result=solve(m,o,(0,0,0));self.assertEqual(result['status'],'UNKNOWN')
        class UnknownAfterFirst:
            calls=0
            def __new__(cls):
                cls.calls+=1
                s=cp_model.CpSolver()
                if cls.calls > 1:
                    original=s.Solve
                    def fail(cm):
                        s.parameters.max_time_in_seconds=0
                        return original(cm)
                    s.Solve=fail
                return s
        result=solve(m,o,(5,5,5),solver_factory=UnknownAfterFirst)
        self.assertEqual(result['status'],'SUCCESS');self.assertEqual(result['adoptedStage'],'1')
        self.assertEqual(result['stages'][2]['status'],'UNKNOWN')
        self.assertEqual(len(result['SEC_PLACE']),2)
        with patch('tt_solver.engine.build') as bad:
            original=build(m,[],{});original[0].NewIntVar(2,1,'bad')
            bad.return_value=original
            self.assertEqual(solve(m,o,(5,0,0))['status'],'MODEL_INVALID')

    def test_third_stage_failure_keeps_fair_solution_and_parameters(self):
        m,o=self.normalized(normal_class())
        solvers=[]
        def factory():
            s=cp_model.CpSolver();solvers.append(s)
            if len(solvers) == 3:
                original=s.Solve
                def fail(cm):
                    s.parameters.max_time_in_seconds=0
                    return original(cm)
                s.Solve=fail
            return s
        r=solve(m,o,(5,5,5),solver_factory=factory)
        self.assertEqual(r['adoptedStage'],'2')
        self.assertEqual(r['stages'][3]['status'],'UNKNOWN')
        self.assertEqual([s.parameters.num_search_workers for s in solvers],[16,8,8])
        self.assertEqual(solvers[0].parameters.num_violation_ls,1)
        self.assertEqual([s['adopted'] for s in r['stages']],[False,False,True,False])
        self.assertTrue(check(m,r,o)['ok'])

    def test_general_teacher_lunch_and_four_in_a_row(self):
        m=normal_class()
        placements=[(i+1,0,p) for i,p in enumerate((2,3,4,5))]
        self.assertEqual(self.constrained(m,placements)[3],cp_model.INFEASIBLE)
        m['blocks']=[dict(grade='3',block='3A',blockLen=1,div='3A',subject='가상이동',teacher='가상교사',hours=1)]
        m,o=self.normalized(m)
        v=build(m,[],{});cm,slot=v[:2]
        cm.Add(v[5][1]['units'][0]['cells'][1,4] == 1)
        cm.Add(slot['3','3A',0][1,4] == 1)
        self.assertEqual(cp_model.CpSolver().Solve(cm),cp_model.INFEASIBLE)

    def test_checker_independently_checks_rules_and_score(self):
        m,o=self.normalized(normal_class())
        result=solve(m,o,(5,5,0));self.assertTrue(check(m,result,o)['ok'])
        # Changing the reported options must be checked against the actual placements.
        bad=copy.deepcopy(result);bad['scores']['가상교사']+=1
        self.assertIn('불편 점수 재계산 불일치',check(m,bad,o)['errors'])
        banned=copy.deepcopy(o)
        row=next(r for r in result['BAN_PLACE'] if r['t']=='가상교사')
        bad=copy.deepcopy(result)
        row2=next(r for r in bad['BAN_PLACE'] if r['t']=='가상교사')
        row2['d'],row2['p']=4,1
        banned['buja']=['가상교사']
        self.assertIn('부장 금1',check(m,bad,banned)['errors'])
        no_days=copy.deepcopy(o);no_days['gangsaDayCount']={'가상강사':1}
        self.assertIn('강사 출근일수 상한',check(m,result,no_days)['errors'])

    def test_daily_load_counts_actual_lessons(self):
        teacher = '가상교사'
        cases = [(1,4,1,0), (1,5,1,1), (2,6,3,6), (3,5,1,4), (4,5,1,8), (5,5,1,16), (5,5,0,0), (5,5,-2,-32)]
        for days, hours, over4, expected in cases:
            with self.subTest(days=days, hours=hours, over4=over4):
                calendar = [[d,p] for d in range(days) for p in (1,2,3,5,6,7)[:hours]]
                raw = full_class()
                raw.update(teachers=[teacher], gangsa=[], blocks=[
                    dict(grade='1',teacher=teacher,subject='이동',block='1A',div='1A1',blockLen=1,hours=1)])
                raw['bans'][0].update(teacher=teacher, hours=len(calendar)-1)
                weights = dict(over4=over4, firstlast=0, lunch=0, run3=0)
                rules = dict(firstLastDays=False, dailyMax=False, subjectOncePerDay=False)
                m, o = self.normalized(raw, dict(calendar=calendar, weights=weights, rules=rules))
                result = solve(m, o, (5,5,5))
                self.assertEqual(result['adoptedStage'], '2.5')
                self.assertEqual(result['scores'], {teacher:expected})
                self.assertTrue(check(m,result,o)['ok'])
                lo, hi = score_bounds(weights,len(calendar),o)
                self.assertTrue(lo <= expected <= hi)

    def test_daily_load_minimum(self):
        m=normal_class();m,o=self.normalized(m,{'weights':{'over4':10,'firstlast':0,'lunch':0,'run3':0}})
        result=solve(m,o,(5,5,5))
        self.assertEqual(result['status'],'SUCCESS');self.assertEqual(result['scores']['가상교사'],0)
        self.assertEqual(result['adoptedStage'],'2.5')
        self.assertTrue(check(m,result,o)['ok'])
        self.assertEqual(score_bounds(o['weights'],12),(-160,160))

    def test_policy_rule_validation(self):
        raw = moving()
        for rules in (None, [], True, 'dailyMin', {'dailyMin': 0}, {'dailyMin': 'false'}, {'dailyMin': None}):
            with self.subTest(rules=rules):
                self.assertTrue(any(e.startswith('rules') for e in validate(raw, {'rules': rules})[2]))
        raw['options'] = {'rules': {'artSplit': False, 'retired': 'ignored'}}
        _, options, errors = validate(raw)
        self.assertEqual(errors, [])
        self.assertEqual(options['rules'], {rule: rule != 'artSplit' for rule in POLICY_RULE_IDS})
        _, options, errors = validate(raw, {'rules': {'dailyMax': False}})
        self.assertEqual(errors, [])
        self.assertEqual(options['rules'], {rule: rule != 'dailyMax' for rule in POLICY_RULE_IDS})

    def test_switched_rules_and_scores(self):
        path = Path(__file__).resolve().parents[2] / 'modules/allocation/tests/fixtures/timetable-cpsat/rules-off/input.json'
        fixture = read_json(path)
        m, options = self.normalized(fixture['model'], fixture['options'])
        options['weights'] = dict(over4=0, lunch=0, run3=0, firstlast=10)
        result = solve(m, options, (10, 5, 5))
        self.assertEqual(result['status'], 'SUCCESS')
        self.assertEqual(result['adoptedStage'], '2.5')
        self.assertLess(result['scores']['가상교사'], 0)
        self.assertTrue(check(m, result, options)['ok'])
        self.assertEqual(len({r['d'] for r in result['BAN_PLACE'] if r['sub'] == '미술'}), 3)
        for rule, error in [('dependents', '종속 과목 중복'), ('blockTimeBan', '블록 금지 칸'), ('artSplit', '미술 2+1 연강')]:
            with self.subTest(rule=rule):
                strict = dict(options, rules=dict(options['rules'], **{rule: True}))
                self.assertEqual(check(m, result, strict)['errors'], [error])

    def test_joined_lunch_counts_in_runs_and_scores(self):
        root = Path(__file__).resolve().parents[2] / 'modules/allocation/tests/fixtures/timetable-cpsat/lunch-joined'
        fixture = read_json(root/'input.json')
        result = read_json(root/'checker.json')[0]['result']
        m, options = self.normalized(fixture['model'], fixture['options'])
        self.assertEqual(result['scores'], {'constructor': 4, 'toString': 0})
        self.assertEqual(m['teacherTotal'].get('toString', 0), 0)
        self.assertEqual(score_bounds(options['weights'], 4), (-16, 16))
        self.assertTrue(check(m, result, options)['ok'])
        enabled = dict(options, rules=dict(options['rules'], maxRun3=True))
        self.assertEqual(check(m, result, enabled)['errors'], ['최대 3연강'])
        enabled['rules']['lunchBreak'] = True
        unjoined = dict(result, scores={'constructor': 2, 'toString': 0})
        self.assertEqual(check(m, unjoined, enabled)['errors'], ['점심 보장'])

    def test_builder_limits_consecutive_periods_across_joined_lunch(self):
        teacher = '가상교사'
        # The two displayed fourth periods occupy real slots 4 and 5.
        monday = [('1', '1A', 2), ('1', '1B', 3), ('1', '1C', 4), ('3', '3A', 4)]
        model = moving()
        model['teachers'], model['gangsa'] = [teacher], []
        model['blocks'] = [
            dict(grade=grade, block=block, blockLen=1, div=block+'1', subject='가상선택', teacher=teacher, hours=1)
            for grade, block, _ in monday
        ]
        model, _ = self.normalized(model)
        for max_run3, expected in ((True, (cp_model.INFEASIBLE,)), (False, (cp_model.FEASIBLE, cp_model.OPTIMAL))):
            with self.subTest(maxRun3=max_run3):
                rules = dict(lunchBreak=False, dailyMin=False, firstLastDays=False, maxRun3=max_run3)
                cm, slots, *_ = build(model, [], {}, rules=rules)
                for grade, block, period in monday:
                    cm.Add(slots[grade, block, 0][0, period] == 1)
                self.assertIn(cp_model.CpSolver().Solve(cm), expected)

    def test_result_serializes_rules_only_when_disabled(self):
        with tempfile.TemporaryDirectory() as tmp:
            for rules, included in (({}, False), ({'dailyMin': True}, False), ({'dailyMin': False}, True)):
                with self.subTest(rules=rules):
                    out = Path(tmp)
                    run(moving(), {'rules': rules}, out, limits=(5, 0, 0))
                    saved = read_json(out/'result.json')
                    self.assertEqual(saved['status'], 'SUCCESS')
                    self.assertEqual('rules' in saved['options'], included)
                    for key in ('calendar','leadExclusion','firstLastDays','dailyMin','dailyMax','splitSubjects','fixedPlacements','teacherAvailability'):
                        self.assertNotIn(key,saved['options'])
                    if included:
                        self.assertIs(saved['options']['rules']['dailyMin'], False)

    def test_checker_rejects_tampering_and_class_overlap(self):
        m,o=self.normalized(full_class());r=solve(m,o,(5,0,0));self.assertTrue(check(m,r,o)['ok'])
        bad=copy.deepcopy(r);bad['BAN_PLACE'][1].update(d=bad['BAN_PLACE'][0]['d'],p=bad['BAN_PLACE'][0]['p'])
        report=check(m,bad,o);self.assertFalse(report['ok']);self.assertIn('교사 실제 시간 중복',report['errors']);self.assertIn('학급 31칸 빈칸/중복',report['errors'])
        bad=copy.deepcopy(r);bad['BAN_PLACE'][0]['rowId']='invented'
        self.assertFalse(check(m,bad,o)['ok'])
        bad=copy.deepcopy(r);bad['scores']={'가상강사':42}
        self.assertFalse(check(m,bad,o)['ok'])

    def test_sparse_block_grid_and_four_excel_sheets(self):
        m=moving();m['blocks'][0].update(blockLen=2,hours=1)
        m,o=self.normalized(m);r=solve(m,o,(5,0,0));r['options']=o;r['checker']=check(m,r,o)
        self.assertEqual(len(r['blockSlots']),2);self.assertEqual(len(r['SEC_PLACE']),1)
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'result.xlsx';write_excel(m,r,path)
            wb=openpyxl.load_workbook(path,data_only=True)
            self.assertEqual(wb.sheetnames,['교사별 시간표','이동수업 배치표','이동수업 분반 상세','검증 요약'])
            for slot in r['blockSlots']:
                self.assertIn('2A',wb.worksheets[1].cell(3+slot['p'],2+slot['d']).value)
            self.assertEqual(wb.worksheets[0].cell(6,1).value,'4교시(1·2학년)')
            self.assertEqual(wb.worksheets[0].cell(7,1).value,'4교시(3학년)')
            wb.close()

    def test_xlsx_labels_never_become_formulas(self):
        m=moving();m['teachers']=['=1+1'];m['gangsa']=['=1+1'];m['blocks'][0]['teacher']='=1+1'
        m,o=self.normalized(m);r=solve(m,o,(5,0,0));r['options']=o;r['checker']=check(m,r,o)
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'result.xlsx';write_excel(m,r,path)
            wb=openpyxl.load_workbook(path)
            self.assertEqual(wb.worksheets[0]['A1'].value,'=1+1')
            self.assertEqual(wb.worksheets[0]['A1'].data_type,'s');wb.close()

    def test_zero_class_grade_without_rows_is_valid(self):
        m = full_class()
        m['classes'].update({'2': 0, '3': 0})
        self.assertEqual(validate(m)[2], [])

    def test_zero_class_grade_with_rows_is_rejected(self):
        for kind, m in [('bans', full_class()), ('blocks', moving())]:
            with self.subTest(kind=kind):
                m['classes'] = {'1': 0, '2': 0, '3': 0}
                self.assertTrue(validate(m)[2])

    def test_daily_min_relaxation_is_opt_in_and_only_removes_lower_bounds(self):
        m, o = self.normalized(normal_class())
        strict = build(m, [], {})[0]
        explicit = build(m, [], {}, daily_min=True)[0]
        relaxed = build(m, [], {}, daily_min=False)[0]
        self.assertEqual(str(strict.Proto()), str(explicit.Proto()))
        self.assertEqual(len(strict.Proto().constraints)-len(relaxed.Proto().constraints), 5)
        self.assertEqual([(v.name,list(v.domain)) for v in strict.Proto().variables],
                         [(v.name,list(v.domain)) for v in relaxed.Proto().variables])

    def test_relaxed_solution_is_never_adopted_or_extracted(self):
        m, o = self.normalized(moving(), {'startLimit': 5})
        calls = []
        def factory():
            s = cp_model.CpSolver()
            calls.append(s)
            if len(calls) == 2:
                original = s.Solve
                def unknown(cm):
                    s.parameters.max_time_in_seconds = 0
                    return original(cm)
                s.Solve = unknown
            return s
        with patch('tt_solver.engine.extract', wraps=extract) as extraction:
            result = solve(m, o, (5,0,0), solver_factory=factory)
        extraction.assert_not_called()
        self.assertEqual(result['status'], 'UNKNOWN')
        self.assertIsNone(result['adoptedStage'])
        self.assertNotIn('SEC_PLACE', result)
        self.assertFalse(result['stages'][0]['adopted'])
        self.assertEqual(result['stages'][0]['relaxed'], 'daily_min')
        self.assertIn(result['stages'][0]['status'], ('OPTIMAL','FEASIBLE'))

    def test_default_start_limit_skips_relaxed_solver(self):
        m, o, errors = validate(moving())
        self.assertEqual(errors, [])
        self.assertEqual(o['startLimit'], 0)
        calls = []
        def factory():
            s = cp_model.CpSolver(); calls.append(s); return s
        result = solve(m,o,(5,0,0),solver_factory=factory)
        self.assertEqual(len(calls),1)
        self.assertEqual(result['stages'][0]['status'],'SKIPPED')
        self.assertEqual(result['stages'][0]['reason'],'zero_limit')
        self.assertTrue(check(m,result,o)['ok'])

    def test_previous_result_hints_follow_row_ids_after_reordering(self):
        for kind in ('blocks','bans'):
            with self.subTest(kind=kind):
                if kind == 'blocks':
                    source=moving();source['blocks'][0]['hours']=1
                    source['blocks'].append(dict(source['blocks'][0],div='2A2',subject='다른선택'))
                else:
                    source=full_class();source['bans'][0]['hours']=15
                    source['bans'].append(dict(source['bans'][0],hours=16,subject='다른수업'))
                m,o=self.normalized(source)
                previous=solve(m,o,(5,0,0))
                key='SEC_PLACE' if kind == 'blocks' else 'BAN_PLACE'
                previous[key].append(dict(previous[key][0],rowId='obsolete'))
                m[kind].reverse()
                o['startLimit']=300
                def factory():
                    s=cp_model.CpSolver()
                    s.parameters.fix_variables_to_their_hinted_value=True
                    return s
                result=solve(m,o,(5,0,0),solver_factory=factory,warm_start=previous)
                self.assertEqual(result['stages'][0]['reason'],'previous_result')
                self.assertEqual(result['warmStart']['matchedRowIds'],2)
                self.assertEqual(result['warmStart']['ignoredRowIds'],1)
                self.assertAlmostEqual(result['warmStart']['matchRate'],2/3)
                self.assertTrue(check(m,result,o)['ok'])
                actual={(r['rowId'],r['d'],r['p']) for r in result[key]}
                expected={(r['rowId'],r['d'],r['p']) for r in previous[key] if r['rowId']!='obsolete'}
                self.assertEqual(actual,expected)

    def test_relaxed_start_then_strict_solution_passes_checker(self):
        m,o=self.normalized(normal_class(),{'startLimit':5})
        result=solve(m,o,(5,0,0))
        self.assertEqual(result['adoptedStage'],'1')
        self.assertFalse(result['stages'][0]['adopted'])
        self.assertTrue(check(m,result,o)['ok'])

    def test_relaxed_hint_contains_blocks_sections_and_homeroom_cells(self):
        m=full_class('2')
        m['blocks']=moving()['blocks']
        m['bans'][0]['hours']=29
        m,o=self.normalized(m,{'startLimit':5})
        hinted_names=[]
        def factory():
            s=cp_model.CpSolver(); original=s.Solve
            def inspect(cm):
                hinted_names.append([cm.Proto().variables[i].name for i in cm.Proto().solution_hint.vars])
                return original(cm)
            s.Solve=inspect
            return s
        result=solve(m,o,(5,0,0),solver_factory=factory)
        for prefix in ('s2','y','u0_','pp0_'):
            self.assertTrue(any(name.startswith(prefix) for name in hinted_names[1]),prefix)
        self.assertTrue(check(m,result,o)['ok'])

    def test_relaxed_feasible_does_not_change_strict_infeasible_status(self):
        m=normal_class()
        m['bans']=m['bans'][:9]
        m['bans'][0]['hours']=23
        m,o=self.normalized(m,{'startLimit':5})
        result=solve(m,o,(5,0,0))
        self.assertIn(result['stages'][0]['status'],('OPTIMAL','FEASIBLE'))
        self.assertEqual(result['status'],'INFEASIBLE')
        self.assertIsNone(result['adoptedStage'])

    def test_prevalidation_contract(self):
        mutations=[lambda m:m.update(_version=2),lambda m:m.pop('teachers'),lambda m:m['blocks'][0].pop('div'),lambda m:m['blocks'][0].update(hours=1.5),lambda m:m.update(flags=['배치 초과']),lambda m:m['blocks'].append(dict(m['blocks'][0],blockLen=3)),lambda m:m['blocks'].append(dict(m['blocks'][0],teacher='다른교사'))]
        for mutate in mutations:
            m=moving();mutate(m)
            self.assertTrue(validate(m)[2])
        m=full_class();m['bans'][0]['hours']=30;self.assertTrue(validate(m)[2])
        m=moving();m['blocks'].append(dict(m['blocks'][0]));self.assertTrue(validate(m)[2])
        m=moving();m['teachers'].append('다른교사');m['gangsa'].append('다른교사')
        m['blocks'].append(dict(m['blocks'][0],teacher='다른교사'))
        self.assertTrue(any('(div, 과목)' in e for e in validate(m)[2]))
        for key,value in [('teachers',[{}]),('blocks',[{}]),('flags',None),('classes',[]),('buja',3)]:
            m=moving();m[key]=value;self.assertTrue(validate(m)[2])
        self.assertTrue(validate(moving(),limits=None)[2])
        m,o,errors=validate(moving());self.assertEqual(errors,[]);self.assertEqual(m['blocks'][0]['rowId'],'blocks:0')
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(run({}, {}, out, (1,0,0))['status'],'VALIDATION_ERROR')


class ServerTests(unittest.TestCase):
    @unittest.skipUnless(os.name == 'nt', 'Windows file sharing behavior')
    def test_atomic_status_retries_while_a_reader_is_open(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'status.json'
            atomic_json(path,{'state':'old'})
            blocked=threading.Event()
            errors=[]
            replace=os.replace
            def observed_replace(source,target):
                try:
                    return replace(source,target)
                except PermissionError:
                    blocked.set()
                    raise
            def write():
                try:
                    atomic_json(path,{'state':'new'})
                except Exception as error:
                    errors.append(error)
            with patch('tt_solver.runner.os.replace',side_effect=observed_replace):
                with path.open('r',encoding='utf-8'):
                    worker=threading.Thread(target=write)
                    worker.start()
                    self.assertTrue(blocked.wait(3),'reader must overlap the atomic commit')
                worker.join(timeout=3)
                self.assertFalse(worker.is_alive())
            self.assertEqual(errors,[])
            self.assertEqual(read_json(path),{'state':'new'})

    def test_open_reuses_running_server(self):
        with tempfile.TemporaryDirectory() as root:
            server=make_server(0,root)
            thread=threading.Thread(target=server.serve_forever);thread.start()
            try:
                with patch('tt_solver.server.webbrowser.open') as browser:
                    serve(server.server_port,root,True)
                    browser.assert_called_once_with(f'http://127.0.0.1:{server.server_port}')
            finally:
                server.shutdown();thread.join();server.runs.close();server.server_close()

    def test_api_round_trip_origin_host_and_restart(self):
        with tempfile.TemporaryDirectory() as root:
            server=make_server(0,root)
            thread=threading.Thread(target=server.serve_forever);thread.start()
            base=f'http://127.0.0.1:{server.server_port}'
            def post(path,data,headers=None):
                return urlopen(Request(base+path,json.dumps(data).encode(),{'Content-Type':'application/json',**(headers or {})}),timeout=10)
            try:
                with urlopen(base+'/') as response:self.assertIn('시간표 로컬 솔버',response.read().decode())
                with self.assertRaises(HTTPError) as error:post('/api/runs',{}, {'Origin':'http://example.invalid'})
                self.assertEqual(error.exception.code,403)
                with self.assertRaises(HTTPError) as error:urlopen(Request(base+'/api/runs',headers={'Host':'attacker.invalid'}))
                self.assertEqual(error.exception.code,403)
                with post('/api/runs',{'model':moving(),'options':{},'limits':[5,0,0]}) as response:rid=json.load(response)['id'];self.assertIsNone(response.headers.get('Access-Control-Allow-Origin'))
                with self.assertRaises(HTTPError) as error:post('/api/runs',{'model':moving(),'options':{},'limits':[5,0,0]})
                self.assertEqual(error.exception.code,409)
                deadline=time.monotonic()+30
                while True:
                    with urlopen(base+'/api/runs/'+rid) as response:status=json.load(response)
                    if status['state'] != '실행 중':break
                    self.assertLess(time.monotonic(),deadline);time.sleep(.1)
                self.assertEqual(status['state'],'SUCCESS',status)
                self.assertEqual(status['result']['options']['startLimit'],0)
                self.assertEqual(status['result']['stages'][0]['reason'],'zero_limit')
                with urlopen(base+f'/api/runs/{rid}/result.xlsx') as response:
                    wb=openpyxl.load_workbook(io.BytesIO(response.read()));self.assertEqual(len(wb.sheetnames),4);wb.close()
                with urlopen(base+'/api/runs') as response:self.assertEqual(len(json.load(response)),1)
                with post('/api/runs',{'model':moving(),'options':{},'limits':[5,0,0],'warmStart':status['result']}) as response:warm_id=json.load(response)['id']
                deadline=time.monotonic()+30
                while True:
                    with urlopen(base+'/api/runs/'+warm_id) as response:warmed=json.load(response)
                    if warmed['state'] != '실행 중':break
                    self.assertLess(time.monotonic(),deadline);time.sleep(.1)
                self.assertEqual(warmed['state'],'SUCCESS',(Path(root)/warm_id/'log.txt').read_text(encoding='utf-8'))
                self.assertEqual(warmed['result']['stages'][0]['reason'],'previous_result')
                self.assertEqual(warmed['result']['warmStart']['matchRate'],1)
                self.assertTrue(warmed['result']['checker']['ok'])
                with post('/api/runs',{'model':moving(),'options':{},'limits':[1800,600,120]}) as response:rid2=json.load(response)['id']
                with post(f'/api/runs/{rid2}/cancel',{}) as response:self.assertIn(json.load(response)['state'],('취소됨','SUCCESS'))
            finally:
                server.shutdown();thread.join();server.runs.close();server.server_close()
            stale=Path(root)/'stale';stale.mkdir();atomic_json(stale/'status.json',{'state':'실행 중','pid':2147483647})
            Runs(root).list()
            self.assertEqual(read_json(stale/'status.json')['state'],'중단됨')


if __name__ == '__main__':
    unittest.main()
