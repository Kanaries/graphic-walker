import { _unstable_encodeRuleValue, isNotEmpty } from '@/utils';
import { IRow, IFilterFiledSimple, IFilterRule } from '../interfaces';
import { newOffsetDate } from './op/offset';

/** Whether a rule lets a single value pass. The answer depends on nothing but the value. */
export const toValuePredicate = (rule: IFilterRule | null): ((value: any) => boolean) => {
    if (!rule) {
        return () => true;
    }
    switch (rule.type) {
        case 'one of': {
            const set = new Set(rule.value.map((x) => _unstable_encodeRuleValue(x)));
            return (value) => set.has(_unstable_encodeRuleValue(value));
        }
        case 'not in': {
            const set = new Set(rule.value.map((x) => _unstable_encodeRuleValue(x)));
            return (value) => !set.has(_unstable_encodeRuleValue(value));
        }
        case 'range': {
            // A missing value is in no range; compared as it is, it would count as 0.
            return (value) => isNotEmpty(value) && (rule.value[0] ?? -Infinity) <= value && value <= (rule.value[1] ?? Infinity);
        }
        case 'temporal range': {
            return (value) => {
                if (!isNotEmpty(value)) return false;
                try {
                    const time = isNotEmpty(rule.offset) ? newOffsetDate(rule.offset)(value).getTime() : new Date(value).getTime();
                    return (rule.value[0] ?? -Infinity) <= time && time <= (rule.value[1] ?? Infinity);
                } catch (error) {
                    console.error(error);
                    return false;
                }
            };
        }
        case 'regexp': {
            try {
                const regexp = new RegExp(rule.value, rule.caseSensitive ? '' : 'i');
                return (value) => isNotEmpty(value) && regexp.test(value);
            } catch (error) {
                console.error(error);
                return () => false;
            }
        }
        default: {
            console.warn('Unresolvable filter rule', rule);
            return () => true;
        }
    }
};

const toFilterFunc = ({ rule, fid }: IFilterFiledSimple): ((row: IRow) => boolean) => {
    const passes = toValuePredicate(rule);
    return (row) => passes(row[fid]);
};

export const filter = (dataSource: IRow[], filters: IFilterFiledSimple[]) => {
    const filterFuncs = filters.map(toFilterFunc);
    return dataSource.filter((which) => {
        for (const f of filterFuncs) {
            if (!f(which)) {
                return false;
            }
        }
        return true;
    });
};
