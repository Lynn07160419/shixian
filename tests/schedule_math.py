import unittest
from server.schedule_math import validate_focus

class ScheduleMathTests(unittest.TestCase):
    def test_work_and_rest_must_fit_the_window(self):
        focus={'work_minutes':60,'session_minutes':25,'break_minutes':5}
        validate_focus({'time':'13:00–14:10','focus':focus})
        validate_focus({'time':'13:00–14:40','focus':focus})
        with self.assertRaises(ValueError):validate_focus({'time':'13:00–14:00','focus':focus})

    def test_invalid_parameters_cannot_bypass_duration_checks(self):
        for focus in [None,{}, {'work_minutes':60,'session_minutes':25,'break_minutes':True},
                      {'work_minutes':60,'session_minutes':0,'break_minutes':5}]:
            with self.assertRaises(ValueError):validate_focus({'time':'13:00–14:10','focus':focus})
        validate_focus({'time':'上午','text':'旧版安排'})
