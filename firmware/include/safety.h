#pragma once

#include "types.h"

void safetyInit();
void safetyEvaluate(IncubatorState& state);
void safetyAcknowledgeAlarm(IncubatorState& state);